import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { copyPass } from './fold-copies.js'
import { Frame, preorder } from './fold-frame.js'
import { addonPass } from './islands/fold-addons.js'
import { dynamicScope } from './host-names/host-names.js'
import { programPath } from './syntax/program-path.js'
import { ownNodes } from './syntax/walks.js'

// After vm-switch: each temporary folded into its one use. Two kinds of temporary hold a step of one
// expression: the island programs' registers, which the backend writes as `let`s of their program
// functions, and the host variables the allocator laid out with the program's own (slot variables,
// the pool's named locals). A write `r = X` (a statement, an item of the sequence an expression
// statement, a `return` or a `throw` evaluates, or an item of an arm's sequence in such a
// statement) folds into the one read of `r` of its use, the first unit after it that mentions `r`
// (a statement, or an item), when the read always runs, no other read sees the write, X commutes
// with the expression statements or items between, and X may run after what the use evaluates
// before the read: for a register, always (the island compiler's add-ons keep the source's
// behaviour, so its order and JavaScript's agree); for a host variable, where the two commute. The host run also folds
// each copy `a = b;` into every read of `a` once the read-once folds have settled (`copyOf`), and
// joins each `+` of two string literals. The folds repeat until none applies. A pair or copy that
// fails any condition stays as it is.

// The expression a statement evaluates first, whole: an expression statement's, a return's or a
// throw's argument, an `if`'s test, a switch's discriminant, a `var` declaration itself (its
// declarators' values, in order); null for any other statement.
function headExpression(statement) {
  if (t.isExpressionStatement(statement)) return statement.expression
  if (t.isVariableDeclaration(statement, { kind: 'var' })) return statement
  if (t.isReturnStatement(statement) || t.isThrowStatement(statement))
    return statement.argument
  if (t.isIfStatement(statement)) return statement.test
  if (t.isSwitchStatement(statement)) return statement.discriminant
  return null
}

// Whether the sequence `sequence` is an arm: a logical's right side or a conditional's
// consequent or alternate. Once the arm runs, its items run in order, each but the last for its
// effect alone.
function isArm(sequence) {
  const up = sequence.parentPath
  return (
    (up.isLogicalExpression() && sequence.key === 'right') ||
    (up.isConditionalExpression() && sequence.key !== 'test')
  )
}

// Whether `statement`, a statement of a list, evaluates its expression whole and in order once
// it is reached: an expression statement, a `return`'s or a `throw`'s argument.
function evaluatesInOrder(statement) {
  return (
    Array.isArray(statement.container) &&
    (statement.isExpressionStatement() ||
      statement.isReturnStatement() ||
      statement.isThrowStatement())
  )
}

// The unit the write `write` stands as and the units after it, or null: `{ statement, item,
// following, level }`. A write that is an expression statement of a list is followed by the
// statements after it; one that is an item of the sequence such a statement evaluates (`item`) by
// the items after it, the last item of an expression statement's sequence by the statements after
// that statement; the last item of a `return`'s or `throw`'s, the statement's value, by nothing. A
// loop's test is evaluated whole and in order at each test, so an item of its sequence is followed
// by the items after it; its last item, the test's value, by nothing. An item of an arm's sequence
// in such a statement is followed by the arm's items after it; the arm's last item, whose value is
// the arm's, by nothing. `level` says whether `following` holds statements or items.
function unitsAround(write) {
  const parent = write.parentPath
  const statementsAfter = (statement) =>
    statement.container.slice(statement.key + 1)
  if (parent.isExpressionStatement() && Array.isArray(parent.container)) {
    const following = statementsAfter(parent)
    return { statement: parent, item: false, following, level: 'statement' }
  }
  if (!parent.isSequenceExpression()) return null
  const items = parent.node.expressions
  const statement = parent.parentPath
  const itemsAfter = items.slice(write.key + 1)
  if (isArm(parent)) {
    const holder = write.getStatementParent()
    if (!itemsAfter.length || !evaluatesInOrder(holder)) return null
    return {
      statement: holder,
      item: true,
      following: itemsAfter,
      level: 'item',
    }
  }
  const loopTest = parent.key === 'test' && statement.isLoop()
  if (!evaluatesInOrder(statement) && !loopTest) return null
  if (itemsAfter.length)
    return { statement, item: true, following: itemsAfter, level: 'item' }
  if (!statement.isExpressionStatement()) return null
  const following = statementsAfter(statement)
  return { statement, item: true, following, level: 'statement' }
}

// The index in `units` (consecutive siblings in the function's pre-order `index`) of the first unit
// holding a use of `binding`, or -1. Consecutive siblings span consecutive runs of the pre-order, so
// the first use at or after the first unit's start falls in the unit whose run holds it.
function firstMention(units, binding, index) {
  if (!units.length) return -1
  const start = index.get(units[0])
  let first = Infinity
  for (const use of [
    ...binding.referencePaths,
    ...binding.constantViolations,
  ]) {
    const at = index.get(use.node)
    if (at >= start && at < first) first = at
  }
  if (first === Infinity) return -1
  for (let j = 0; j < units.length; j++) {
    const end =
      j + 1 < units.length
        ? index.get(units[j + 1])
        : index.get(units[j]) + preorder(units[j]).size
    if (first < end) return j
  }
  return -1
}

// The use of the write `write` of temporary `binding`: the first unit after it that mentions the
// temporary, or null: `{ statement, item, level, next, skipped, head, between }`, the write's
// statement, whether it is a sequence item, the units' level, the use, the units between, the
// expression the use evaluates first and those the units between do. The units between
// (expression statements, or items) do not mention the temporary, and X moves past them
// (`ordered`); a statement of another kind between ends the search: it may leave the list or
// declare a name.
function useOf(write, binding, index) {
  const units = unitsAround(write)
  if (!units) return null
  const { statement, item, following, level } = units
  const found = firstMention(following, binding, index)
  if (found < 0) return null
  const next = following[found]
  const skipped = following.slice(0, found)
  const use = { statement, item, level, next, skipped }
  if (level === 'item') return { ...use, head: next, between: skipped }
  const head = headExpression(next)
  if (!head || !skipped.every((n) => t.isExpressionStatement(n))) return null
  return { ...use, head, between: skipped.map((n) => n.expression) }
}

// Whether the write `write` reads its variable first: an update (`r++`), a compound assignment
// (`r += 1`). The value it reads is no expression a fold can replace.
const readsFirst = (write) =>
  write.isUpdateExpression() ||
  (write.isAssignmentExpression() && write.node.operator !== '=')

// The reads of `binding` a fold into `use` replaces, or null where one inside the use keeps the
// write, as a write inside it that reads first does. Every read inside the use counts. The fold replaces those the unit makes itself: a next
// statement's own, a next item's in the write's statement. Any other (in a statement the next
// statement holds, an `if`'s body say) must read a later write, one written whole before it in
// its own or an enclosing list (`writtenBefore`); a next item holds no statement of the function,
// so there it keeps the write. A next item may be the read itself (`t = X, t`).
function readsIn({ statement, level, next }, binding) {
  const isInside = (use) => use.find((p) => p.node === next)
  if (binding.constantViolations.some((w) => readsFirst(w) && isInside(w)))
    return null
  const inside = binding.referencePaths.filter(isInside)
  const holder = level === 'statement' ? next : statement.node
  const own = (read) => read.getStatementParent().node === holder
  const settled = inside.every(
    (read) =>
      own(read) ||
      (level === 'statement' && writtenBefore(read, binding, next)),
  )
  return settled ? inside.filter(own) : null
}

// Whether no use of `binding` but `reads`, the reads of the unit `next`, sees the write `write` of
// the list `list`: the next use after the unit is a write of this list no transfer of control
// passes (`passed`), or there is none, or the reads are the binding's only ones (no later read can
// see the write, whatever writes follow); in a loop they must be. A write takes effect after its
// operands are evaluated, so it is placed at its subtree's end: a read in its own right side comes
// before it.
function seenOnlyBy(reads, write, binding, { next, list }, { fn, index }) {
  const { referencePaths, constantViolations } = binding
  const values = [...referencePaths, ...constantViolations.filter(readsFirst)]
  if (values.length === reads.length) return true
  if (write.findParent((p) => p === fn || p.isLoop()) !== fn) return false
  const end = (node) => index.get(node) + preorder(node).size
  const at = (use) =>
    constantViolations.includes(use) ? end(use.node) : index.get(use.node)
  const after = [...referencePaths, ...constantViolations]
    .filter((use) => index.get(use.node) >= end(next))
    .sort((a, b) => at(a) - at(b))[0]
  if (!after) return true
  return alwaysWrites(after, binding, list) && !passed(write, after, list, fn)
}

// Whether control can leave the list `list` between its write `write` and its later write `after`,
// so that code past the list runs without `after`: by a `break` of a statement between them (one of
// a loop inside it too), or by a throw, where a `try` of the function `fn` takes it.
function passed(write, after, list, fn) {
  const at = (use) => list.indexOf(use.getStatementParent().node)
  const leaves = list
    .slice(at(write), at(after))
    .some((statement) => ownNodes(statement).some((n) => t.isBreakStatement(n)))
  const taken = (p) =>
    p.parentPath?.isTryStatement() &&
    (p.key === 'block' || (p.key === 'handler' && p.parent.finalizer))
  return leaves || write.findParent((p) => p === fn || taken(p)) !== fn
}

// The fold of one write of temporary `binding` in `frame`, or null: `{ write, statement, item,
// next, skipped, level, reads }`, the write's path, its use (`useOf`) and the read paths its
// value replaces.
function foldOf(binding, write, frame) {
  if (!t.isAssignmentExpression(write.node, { operator: '=' })) return null
  const use = useOf(write, binding, frame.index)
  if (!use) return null
  const { statement, item, level, next, skipped, head, between } = use
  const reads = readsIn(use, binding)
  if (!reads?.length) return null
  // A register read twice holds a read of a host slot the source read at each place.
  if (
    reads.length > 1 &&
    !(frame.kind === 'register' && hostSlotRead(write.node.right, frame.fn))
  )
    return null
  const place = { next, list: statement.container }
  if (!seenOnlyBy(reads, write, binding, place, frame)) return null
  // The read must always run once the statement runs, so X runs exactly as often as before, and
  // X may run after what precedes the read.
  return reads.every((read) => frame.ordered(write, head, read, between))
    ? { write, statement, item, next, skipped, level, reads }
    : null
}

// Whether the use `use` of `binding` is a write that reads nothing first and always runs once its
// statement in `list` is reached: the statement's whole expression, or an item of the statement's own sequence. A write
// in an arm (`c && (r = 2)`, an `if`'s body) may not run, and an earlier value would reach past it.
function alwaysWrites(use, binding, list) {
  if (!binding.constantViolations.includes(use) || readsFirst(use)) return false
  const statement = use.getStatementParent()
  if (!list.includes(statement.node) || !statement.isExpressionStatement())
    return false
  const expression = statement.node.expression
  return (
    expression === use.node ||
    (t.isSequenceExpression(expression) &&
      expression.expressions.includes(use.node))
  )
}

// Whether a whole write statement of `binding` (`r = …;`) always runs before the read `read`
// inside the statement `next`: one stands before the read in its own statement list, or before
// the statement holding it in an enclosing list inside `next`. An earlier statement of a list runs
// before the next, so the read reads that write or a later one.
function writtenBefore(read, binding, next) {
  for (
    let statement = read.getStatementParent();
    statement && statement.node !== next;
    statement = statement.parentPath?.getStatementParent()
  ) {
    if (!Array.isArray(statement.container)) continue
    const earlier = statement.container.slice(0, statement.key)
    if (
      earlier.some(
        (node) =>
          t.isExpressionStatement(node) &&
          binding.constantViolations.some((w) => w.node === node.expression),
      )
    )
      return true
  }
  return false
}

// A read of a host slot: a member, with a literal key, of a name bound outside the program
// function `fn`.
function hostSlotRead(node, fn) {
  if (!t.isMemberExpression(node) || !t.isIdentifier(node.object)) return false
  if (node.computed && !t.isLiteral(node.property)) return false
  const binding = fn.scope.getBinding(node.object.name)
  return (
    Boolean(binding) &&
    !fn.isAncestor(binding.scope.path) &&
    binding.scope.path !== fn
  )
}

// The expression a fold writes in place of `read`: a member written where the register was called
// (a call's callee, a tagged template's tag) is `(0, X)`, since `X(…)` would pass X's object as
// `this` where the register's call passed none.
function placed(read, value) {
  const called =
    ((read.parentPath.isCallExpression() ||
      read.parentPath.isOptionalCallExpression()) &&
      read.key === 'callee') ||
    (read.parentPath.isTaggedTemplateExpression() && read.key === 'tag')
  return called &&
    (t.isMemberExpression(value) || t.isOptionalMemberExpression(value))
    ? t.sequenceExpression([t.numericLiteral(0), value])
    : value
}

// The units the folds of one pass take: a statement fold takes both statements whole, and the
// statements between; a sequence item's fold takes its item, its statement in part, and the next
// item and the items between, or the next statement and the statements between whole. The fold's
// proof read the units between as the pass found them, so no other fold may change them.
// `take(fold)` takes a fold's units and is true when no fold taken before touches them.
class Claims {
  constructor() {
    this.whole = new Set()
    this.partial = new Set()
    this.items = new Set()
  }

  free(statement) {
    return !this.whole.has(statement) && !this.partial.has(statement)
  }

  take({ write, statement, item, next, skipped, level }) {
    const { whole, partial, items } = this
    const after = [...skipped, next]
    if (!item) {
      if (!this.free(statement.node) || !after.every((n) => this.free(n)))
        return false
      whole.add(statement.node)
      after.forEach((n) => whole.add(n))
      return true
    }
    const nextIsItem = level === 'item'
    if (whole.has(statement.node) || items.has(write.node)) return false
    if (
      nextIsItem
        ? after.some((n) => items.has(n))
        : !after.every((n) => this.free(n))
    )
      return false
    partial.add(statement.node)
    items.add(write.node)
    after.forEach((n) => (nextIsItem ? items.add(n) : whole.add(n)))
    return true
  }
}

// The folds of one pass over the functions under `root` of `kind`, each decided on the tree as
// the pass found it: every fold whose units no other fold of the pass touches (`Claims`).
function foldsOf(root, kind) {
  const folds = []
  const claims = new Claims()
  root.traverse({
    Function(fn) {
      if (kind === 'host' && dynamicScope(fn.node)) return
      const frame = new Frame(kind, fn)
      for (const binding of Object.values(fn.scope.bindings)) {
        if (!frame.holds(binding)) continue
        for (const write of binding.constantViolations) {
          const fold = foldOf(binding, write, frame)
          if (fold && claims.take(fold)) folds.push(fold)
        }
      }
    },
  })
  return folds
}

// One pass: the folds `foldsOf` finds, made. Returns how many were made.
function foldPass(root, kind) {
  root.scope.crawl()
  const folds = foldsOf(root, kind)
  const sequences = new Set()
  for (const { write, statement, item, reads } of folds) {
    const value = write.node.right
    reads.forEach((read, i) =>
      read.replaceWith(placed(read, i ? t.cloneNode(value, true) : value)),
    )
    if (item) {
      sequences.add(write.parentPath)
      write.remove()
    } else statement.remove()
  }
  // A sequence left with one item is that item.
  for (const sequence of sequences)
    if (sequence.node.expressions.length === 1)
      sequence.replaceWith(sequence.node.expressions[0])
  return folds.length
}

// Joins each `+` of two string literals under `root` into one literal, innermost first: the
// concatenation is the literals' own, and runs no code. Returns how many were joined.
export function joinPass(root) {
  let joined = 0
  root.traverse({
    BinaryExpression: {
      exit(path) {
        const { operator, left, right } = path.node
        if (
          operator !== '+' ||
          !t.isStringLiteral(left) ||
          !t.isStringLiteral(right)
        )
          return
        path.replaceWith(t.stringLiteral(left.value + right.value))
        joined++
      },
    },
  })
  return joined
}

// Drops the declarators of temporaries of `kind` nothing uses any longer: a host variable's only
// where it has no initializer and its declaration is a statement of a list (not a loop's head).
function dropUnused(root, kind) {
  root.scope.crawl()
  root.traverse({
    Function(fn) {
      if (kind === 'host' && dynamicScope(fn.node)) return
      const frame = new Frame(kind, fn)
      for (const binding of Object.values(fn.scope.bindings)) {
        if (!frame.holds(binding)) continue
        if (binding.referencePaths.length || binding.constantViolations.length)
          continue
        const { node, parentPath } = binding.path
        if (
          kind === 'host' &&
          (!binding.path.isVariableDeclarator() ||
            node.init ||
            !Array.isArray(parentPath.container))
        )
          continue
        // Babel removes the declaration with its last declarator.
        binding.path.remove()
      }
    },
  })
}

/**
 * Folds the register temporaries of the island programs `programs` (each `{ call, top, helpers }`:
 * the program call node the island decode placed in `ast`, and its prelude) into their uses, and
 * removes the compiler's add-ons ([fold-addons.js]). Returns `{ folded, addons }`, how many
 * register writes were folded and how many add-ons rewritten.
 */
export function foldIslandRegisters(ast, programs) {
  const byCall = new Map(programs.map((p) => [p.call, p]))
  const found = []
  if (byCall.size)
    traverse(ast, {
      CallExpression(path) {
        if (!byCall.has(path.node)) return
        found.push({
          program: path.get('callee'),
          prelude: byCall.get(path.node),
        })
        path.skip()
      },
    })
  let folded = 0
  let addons = 0
  for (const { program, prelude } of found) {
    for (;;) {
      const made = foldPass(program, 'register')
      const rewritten = addonPass(program, prelude)
      folded += made
      addons += rewritten
      if (!made && !rewritten) break
    }
    dropUnused(program, 'register')
  }
  return { folded, addons }
}

/**
 * Folds the host temporaries of `ast` (each `var` of a function no nested function uses, in a
 * function with no `with` or direct `eval`) into their uses where the fold's order proof holds,
 * writes each copy's reads as its source (`copyOf`), joins each `+` of two string literals, round
 * after round, and drops the declarators left unused, in place. Returns `{ folded, joined, copies
 * }`, how many writes were folded, `+` joined and copies folded.
 */
export function foldHostTemporaries(ast) {
  const program = programPath(ast)
  let folded = 0
  let joined = 0
  let copies = 0
  for (;;) {
    const made = foldPass(program, 'host')
    // Copies fold only once the read-once folds have settled: a value still on its way to a copy
    // reaches it first, so the string stages see the read-once fold's shapes unchanged.
    const copied = made ? 0 : copyPass(program)
    const joins = joinPass(program)
    folded += made
    copies += copied
    joined += joins
    if (!made && !copied && !joins) break
  }
  dropUnused(program, 'host')
  return { folded, joined, copies }
}
