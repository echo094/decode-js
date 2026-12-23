import { CallForms } from './call-forms.js'
import { joinPass } from './fold-temporaries.js'
import { isMachineryCapture } from './machinery-captures/machinery-captures.js'
import { quiet } from './quiet-values.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { dropUnreadParameters } from './unread-parameters.js'
import { dynamicScope } from './host-names/host-names.js'
import { programPath } from './syntax/program-path.js'

// After vm-switch, last: the writes of the variables no code reads, and then the declarations no
// code mentions. A store into a variable no read sees changes nothing the program observes, so it
// goes; its value is kept where evaluating it could run code, and goes where it runs nothing. A
// bind through the captured `call` and `bind` runs none of the function it binds, so the dead
// binds go, written or discarded, then the functions only they mentioned, then what only those
// functions read. The parameters a merged function's split left unread go with their arguments, which
// can leave more unread. Repeated until nothing applies.

// The proved push `t[P](…)` whose object is the mention or write `path` of `t` (`(t = [])[P](…)`
// for its write), when its arguments are quiet: the call's path, or null.
function pushOn(path, proved, forms) {
  const member = path.parentPath
  const call = member.parentPath
  if (path.key !== 'object' || !call?.isCallExpression()) return null
  if (call.node.callee !== member.node || !proved.pushes.has(call.node))
    return null
  return call.get('arguments').every((a) => quiet(a, forms, proved))
    ? call
    : null
}

// The writes of `binding` (paths): its writes, an element write `R[N] = V` by a number literal of
// a proved recipe array `R`, and a proved push onto its fresh array, each such push in place of
// the mention or write it holds; null when a mention is none of these.
function writesOf(binding, proved, forms) {
  const writes = binding.constantViolations.map(
    (w) => pushOn(w, proved, forms) ?? w,
  )
  const array = proved.arrays.has(binding.identifier)
  for (const ref of binding.referencePaths) {
    const push = pushOn(ref, proved, forms)
    const member = ref.parentPath
    const write = member.parentPath
    if (push) writes.push(push)
    else if (
      array &&
      ref.key === 'object' &&
      member.node.computed &&
      member.get('property').isNumericLiteral() &&
      write.isAssignmentExpression({ operator: '=' }) &&
      write.node.left === member.node
    )
      writes.push(write)
    else return null
  }
  return writes
}

// Whether `binding` is a candidate: a host variable (`isFunctionVariable`) or a declared function of a function (not the
// program), in a function no `with` or direct `eval` reaches (`reachable` of its node), every
// mention a write (`writes`, not null), every write a plain `=` or its declarator, and a push
// among them discarded.
function candidate(binding, writes, reachable) {
  if (!isFunctionVariable(binding) && binding.kind !== 'hoisted') return false
  const owner = binding.scope.path
  if (owner.isProgram() || !owner.isFunction()) return false
  if (!writes || !reachable(owner.node)) return false
  return (
    binding.constantViolations.every(
      (w) =>
        w.isAssignmentExpression({ operator: '=' }) &&
        w.get('left').isIdentifier(),
    ) && writes.every((w) => !w.isCallExpression() || discarded(w))
  )
}

// Whether the value of the expression at `path` is discarded: a whole expression statement, a
// `for` head's init or update, an item of a sequence but its last, the last of a discarded
// sequence, or the right side of a discarded logical.
function discarded(path) {
  const up = path.parentPath
  if (up.isExpressionStatement()) return true
  if (up.isForStatement() && (path.key === 'init' || path.key === 'update'))
    return true
  if (up.isSequenceExpression())
    return path.key < up.node.expressions.length - 1 || discarded(up)
  if (up.isLogicalExpression() && path.key === 'right') return discarded(up)
  return false
}

// Removes the expression at `path`, whose value is discarded and whose evaluation runs nothing.
// Returns the node that now stands where `path`'s parent stood, or null when none does.
function removeQuiet(path) {
  const up = path.parentPath
  if (up.isExpressionStatement()) {
    up.remove()
    return null
  }
  if (up.isForStatement()) {
    path.remove()
    return null
  }
  if (up.isSequenceExpression()) {
    path.remove()
    if (up.node.expressions.length === 1) up.replaceWith(up.node.expressions[0])
    return up.node
  }
  // A logical's right side: the logical is its left side, evaluated and tested as before.
  up.replaceWith(up.node.left)
  return up.node
}

// The changes of one round: a path inside or around a changed node waits for the next round, which
// reads the tree afresh. `changed` holds each changed node and each node standing in its place
// (a path read before the change sees the old node, a path above it the new one); `above` holds
// the nodes around them.
class Changes {
  constructor() {
    this.changed = new Set()
    this.above = new Set()
  }

  // Records the change about to be made at `path`.
  add(path) {
    this.changed.add(path.node)
    for (let p = path.parentPath; p; p = p.parentPath) this.above.add(p.node)
  }

  // Records `node`, standing where a change was made.
  stand(node) {
    if (node) this.changed.add(node)
  }

  // Whether no change was made at, inside or around `path`.
  clear(path) {
    if (this.above.has(path.node)) return false
    for (let p = path; p; p = p.parentPath)
      if (this.changed.has(p.node)) return false
    return true
  }
}

// The outermost function holding `path`, or null at the program's top level.
function outermostFunction(path) {
  let outer = null
  for (let at = path.getFunctionParent(); at; at = at.getFunctionParent())
    outer = at
  return outer
}

// A test of a function's node, each decided once: whether no `with` or direct `eval` reaches it.
function staticFunctions() {
  const decided = new Map()
  return (fn) => {
    if (!decided.has(fn)) decided.set(fn, !dynamicScope(fn))
    return decided.get(fn)
  }
}

// One round over the program path `program`: the discarded statements that run nothing, then each
// candidate's writes, then each declaration of a candidate no mention is left of. A path near a
// change waits for the next round (`Changes`).
class Round {
  constructor(program, forms, proved) {
    this.program = program
    this.forms = forms
    this.proved = proved
    this.reachable = staticFunctions()
    this.changes = new Changes()
    this.counts = { writes: 0, values: 0, declarations: 0 }
    this.waiting = 0
  }

  // Runs the round. Returns `{ counts, again }`: what it removed, and whether another round may
  // remove more (this one changed something or left a write waiting).
  run() {
    this.removeQuietStatements()
    for (const binding of functionBindings(this.program)) {
      const writes = writesOf(binding, this.proved, this.forms)
      if (!candidate(binding, writes, this.reachable)) continue
      for (const write of writes) this.removeWrite(write)
      if (!writes.length) this.removeDeclaration(binding.path)
    }
    const { counts, waiting } = this
    const again = waiting > 0 || Object.values(counts).some((n) => n > 0)
    return { counts, again }
  }

  quiet(path) {
    return quiet(path, this.forms, this.proved)
  }

  // Removes each expression statement of a list inside a function whose value is discarded and
  // runs nothing, in a function no `with` or direct `eval` reaches: a store the backend left as
  // its value (its register unread), a bind through the captured `call` and `bind` among them.
  // Each counts as a write removed whole.
  removeQuietStatements() {
    const statements = []
    this.program.traverse({
      ExpressionStatement: (statement) => {
        if (!Array.isArray(statement.container)) return
        const outer = outermostFunction(statement)
        if (!outer || !this.reachable(outer.node)) return
        if (this.quiet(statement.get('expression'))) statements.push(statement)
      },
    })
    for (const statement of statements) statement.remove()
    this.counts.writes += statements.length
  }

  // Removes the write `write` whole where it is discarded and runs nothing, as a push always is;
  // any other is reduced to its value.
  removeWrite(write) {
    const { changes, counts } = this
    if (!changes.clear(write)) {
      this.waiting++
      return
    }
    const whole =
      write.isCallExpression() ||
      (discarded(write) && this.quiet(write.get('right')))
    if (whole) {
      changes.add(write.parentPath)
      changes.stand(removeQuiet(write))
      counts.writes++
      return
    }
    const value = write.node.right
    changes.add(write)
    changes.stand(value)
    write.replaceWith(value)
    counts.values++
  }

  // Removes the declaration at `path` (a declarator or a function declaration), its `var` with its
  // last declarator.
  removeDeclaration(path) {
    if (!this.changes.clear(path) || !this.quietDeclaration(path)) return
    let gone = path
    if (path.isVariableDeclarator()) {
      const declaration = path.parentPath
      if (!Array.isArray(declaration.container)) return
      if (declaration.node.declarations.length === 1) gone = declaration
    }
    this.changes.add(gone)
    gone.remove()
    this.counts.declarations++
  }

  // Whether declaring what `path` declares runs nothing, or captures a built-in for decoded
  // machinery (`isMachineryCapture`).
  quietDeclaration(path) {
    if (path.isFunctionDeclaration()) return true
    if (!path.isVariableDeclarator()) return false
    const { id, init } = path.node
    return !init || isMachineryCapture(id) || this.quiet(path.get('init'))
  }
}

/**
 * The bare reads under the program path `program`: expression statements of a list that are only
 * the name of a host variable (`isFunctionVariable`) of a function (not the program), in a function no
 * `with` or direct `eval` reaches. Such a read does nothing: a declared `var` is never in a temporal
 * dead zone, nor is a slot's marked `let`, declared before any code of its function runs. Read
 * afresh; the census's `bareReads` axis counts them.
 */
export function bareReads(program) {
  program.scope.crawl()
  const reads = []
  const reachable = staticFunctions()
  program.traverse({
    ExpressionStatement(statement) {
      const expression = statement.get('expression')
      if (!expression.isIdentifier() || !Array.isArray(statement.container))
        return
      const binding = statement.scope.getBinding(expression.node.name)
      if (!isFunctionVariable(binding)) return
      const owner = binding.scope.path
      if (owner.isFunction() && reachable(owner.node)) reads.push(statement)
    },
  })
  return reads
}

// Every binding of the program's scope and of every function scope under the program path
// `program`, read afresh.
function functionBindings(program) {
  program.scope.crawl()
  const bindings = Object.values(program.scope.bindings)
  program.traverse({
    Function(fn) {
      bindings.push(...Object.values(fn.scope.bindings))
    },
  })
  return bindings
}

/**
 * Removes, in place, each bare read of a function's `var` (`bareReads`), then each discarded
 * statement that runs nothing, each write of a variable no code reads (its value kept where it
 * could run code), each declaration no code mentions and each unread parameter of a split function
 * (`dropUnreadParameters`), repeated until none applies, then joins each `+`
 * of two string literals the reductions left. `captures` are
 * `recoverBuiltinCaptures`' records, naming the captured `call` and `bind`; `proved` is
 * `decodeStringRecipes`' (`arrays`, `pushes`, `reads`), whose element writes and pushes count as
 * writes and whose element reads run nothing.
 * Returns `{ writes, values, declarations, parameters }`: the writes removed whole (a discarded
 * statement that runs nothing among them), the writes whose value stayed, the declarations and the
 * parameters removed.
 */
export function removeUnreadWrites(
  ast,
  captures,
  proved = { arrays: new Set(), pushes: new Set(), reads: new Set() },
) {
  const forms = new CallForms(captures)
  const census = { writes: 0, values: 0, declarations: 0, parameters: 0 }
  const program = programPath(ast)
  // A bare read sees no value, so it goes before the reads are counted.
  for (const statement of bareReads(program)) statement.remove()
  for (;;) {
    const { counts, again } = new Round(program, forms, proved).run()
    for (const [kind, count] of Object.entries(counts)) census[kind] += count
    if (again) continue
    // The round changed nothing, so the scopes it read are the tree's.
    const dropped = dropUnreadParameters(program, forms, proved)
    if (!dropped) break
    census.parameters += dropped
  }
  // A write reduced to its value can leave two string literals joined by `+`
  // (`(a = "as") + (b = "yn")`); the host runs' own join finishes them.
  joinPass(program)
  return census
}
