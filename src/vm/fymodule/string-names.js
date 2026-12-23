import * as t from '@babel/types'
import { builtinName } from './builtin-names.js'
import { quietPrefix } from './getter-order.js'
import { alwaysWrites, outerFunctions } from './string-tables.js'
import { dynamicScope } from './host-names/host-names.js'

// After the strings are decoded: the strings the program reads through a name written once a
// string, written where they are read. A member key always, `x[K]` as `x["slice"]` (the driver
// writes every such key as `x.slice` once, after the stages): a source names the property where it
// reads it. Any other read as the string when the string is a built-in name (`builtin-names.js`: a
// `typeof` result, a global, a member or an event of the environment), which a source writes as a
// literal, or when the name is read once; a string of the program's own read in several places
// keeps its name, the variable its source most likely had. A name holds its string at a read when its one write, a string
// literal or a copy of a name that holds one there, is proved to run before the read: the read
// lies in a later item of the write's own sequence or declaration, which runs after it wherever
// the write stands; or in a later statement of the statement list whose statement always runs the
// write, past no function declaration (hoisted, it can run before); or the name is the outer
// function's own, written by a statement of its body, and no read of it can run before that
// statement (the quiet prefix of `getter-order.js`, the order proof of the string tables' and the
// inline strings' folds). A write left unread goes with the unread writes.

// The path of `binding`'s one write, a declarator with a value or `name = …`, or null.
export function oneWrite(binding) {
  if (!['var', 'let', 'const'].includes(binding.kind)) return null
  const init = binding.path.isVariableDeclarator() && binding.path.node.init
  const writes = [
    ...(init ? [binding.path] : []),
    ...binding.constantViolations,
  ]
  if (writes.length !== 1) return null
  const [write] = writes
  if (write.isVariableDeclarator()) return write
  return write.isAssignmentExpression({ operator: '=' }) &&
    write.get('left').isIdentifier()
    ? write
    : null
}

// The statement in a statement list that always runs the write `write`, in the function that
// declares `binding`, or null.
export function writingStatement(write, binding) {
  const statement = write.isVariableDeclarator()
    ? write.parentPath
    : write.getStatementParent()
  if (!statement?.inList || !alwaysWrites(statement.node, write.node))
    return null
  const owner = binding.scope.getFunctionParent()?.path ?? null
  return statement.getFunctionParent() === owner ? statement : null
}

// The statement of the list holding `statement` that holds `at`, reached past no function
// declaration, or null.
function laterInList(statement, at) {
  for (let path = at; path; path = path.parentPath) {
    // A declared function is made where its scope starts, so it can run before the write; one
    // standing in the list itself too.
    if (path.isFunctionDeclaration()) return null
    if (
      path.parentPath?.node === statement.parentPath.node &&
      path.listKey === statement.listKey
    )
      return path
  }
  return null
}

// Whether `at` lies in a later item of the sequence or declaration whose item is the write `write`
// (`K = "slice", x[K]`; `var K = "slice", y = x[K]`): the items run in order.
function laterItem(write, at) {
  const items = write.parentPath
  if (!items.isSequenceExpression() && !items.isVariableDeclaration())
    return false
  const item = at.find((path) => path.parentPath?.node === items.node)
  return Boolean(item && item.listKey === write.listKey && item.key > write.key)
}

/**
 * The order proof of one outer function `outer`: whether a name's one write runs before a read.
 * `captures` are the built-in capture recovery's, naming the bound `call` and `bind` the quiet
 * prefix reads.
 */
export class WriteOrder {
  constructor(outer, captures) {
    this.outer = outer
    this.captures = captures
    this.clears = new Map()
  }

  // The first statement of the outer function's body a read of its own `binding` can run before.
  clearOf(binding) {
    if (!this.clears.has(binding))
      this.clears.set(
        binding,
        quietPrefix(this.outer, [binding], this.captures, new Set()).clear,
      )
    return this.clears.get(binding)
  }

  /**
   * Whether `binding`'s write `write` (a declarator or `name = …`) runs before the read `at`: `at`
   * lies in a later item of the write's sequence or declaration, wherever the write stands; or,
   * with `statement` the statement of a statement list that always runs the write (from
   * `writingStatement`, null where there is none), `at` lies under a later statement of the list,
   * reached past no function declaration, or the name is the outer function's own, `statement`
   * one of its body's, and that statement before the quiet prefix with the name hot ends.
   */
  before(binding, { statement, write }, at) {
    if (laterItem(write, at)) return true
    if (!statement) return false
    const later = laterInList(statement, at)
    if (later && later.key > statement.key) return true
    return (
      binding.scope === this.outer.scope &&
      statement.parentPath.node === this.outer.node.body &&
      statement.key < this.clearOf(binding)
    )
  }
}

class StringNames {
  constructor(outer, captures) {
    this.order = new WriteOrder(outer, captures)
    this.values = new Map()
  }

  // `{ value, statement, write }` of `binding`, its string, the statement that always runs its
  // write (null where none does) and the write, or null.
  valueOf(binding) {
    if (this.values.has(binding)) return this.values.get(binding)
    this.values.set(binding, null)
    const write = oneWrite(binding)
    const statement = write && writingStatement(write, binding)
    const source = write?.get(write.isVariableDeclarator() ? 'init' : 'right')
    let value = null
    if (write && source.isStringLiteral()) value = source.node.value
    else if (write && source.isIdentifier()) {
      const from = source.scope.getBinding(source.node.name)
      if (from && this.holds(from, source)) value = this.valueOf(from).value
    }
    const out = value === null ? null : { value, statement, write }
    this.values.set(binding, out)
    return out
  }

  // How many places read `binding`: its reads, and the member keys an earlier run of the stage
  // wrote as the string (`extra.fymoduleFoldedKeys` on its write), each still a place the string is
  // read. A read a later stage removed (a write nothing read) is no longer one.
  readsOf(binding) {
    const { node } = this.valueOf(binding).write
    return binding.referencePaths.length + (node.extra?.fymoduleFoldedKeys ?? 0)
  }

  // Whether `binding` holds its string at the read `at`.
  holds(binding, at) {
    const known = this.valueOf(binding)
    return Boolean(known) && this.order.before(binding, known, at)
  }
}

// Whether `path` is the key of a computed member read or write.
const memberKey = (path) =>
  path.key === 'property' &&
  (path.parentPath.isMemberExpression({ computed: true }) ||
    path.parentPath.isOptionalMemberExpression({ computed: true }))

// Whether the read `path` of a name may be written as a string: a read whose value is all it
// gives. A callee or a tag would throw another message for a string. (`delete` of the name needs
// no guard: Babel records it as a write, so the name has no one write and is never folded.)
const valueRead = (path) =>
  path.isReferencedIdentifier() &&
  !(
    (path.key === 'callee' &&
      (path.parentPath.isCallExpression() ||
        path.parentPath.isNewExpression() ||
        path.parentPath.isOptionalCallExpression())) ||
    (path.key === 'tag' && path.parentPath.isTaggedTemplateExpression())
  )

// Folds the names `outer` reads, as member keys and in other reads; returns the census.
function foldIn(outer, captures) {
  const names = new StringNames(outer, captures)
  const keys = []
  const reads = []
  const folded = new Set()
  let kept = 0
  outer.traverse({
    Identifier(path) {
      const key = memberKey(path)
      if (!key && !valueRead(path)) return
      const binding = path.scope.getBinding(path.node.name)
      const known = binding && names.valueOf(binding)
      if (!known) return
      // Another read keeps a string of the program's own that is read in several places.
      if (!key && !builtinName(known.value) && names.readsOf(binding) !== 1)
        return
      if (!names.holds(binding, path)) {
        if (key) kept++
        return
      }
      ;(key ? keys : reads).push({ path, value: known.value })
      folded.add(binding)
    },
  })
  for (const { path, value } of keys) {
    const { node } = names.valueOf(path.scope.getBinding(path.node.name)).write
    node.extra = {
      ...node.extra,
      fymoduleFoldedKeys: (node.extra?.fymoduleFoldedKeys ?? 0) + 1,
    }
    path.parentPath.node.property = t.stringLiteral(value)
  }
  for (const { path, value } of reads) {
    if (path.parentPath.isObjectProperty({ shorthand: true }))
      path.parentPath.node.shorthand = false
    path.replaceWith(t.stringLiteral(value))
  }
  return { names: folded.size, folded: keys.length, kept, reads: reads.length }
}

/**
 * Writes, in place, in every outer function of `ast` with no `with` or direct `eval`, each read of
 * a name holding a string there as that string: a member key always, `x[K]` as `x["slice"]`;
 * another read, but a callee or a tag, when the string is a built-in name or the name is read
 * once. `captures` are the built-in capture
 * recovery's (`recoverBuiltinCaptures`), naming the bound `call` and `bind` the order proof reads.
 * Returns the census: the names folded, the keys folded (`folded`), the member keys reading a name
 * that holds a string kept, its order unproved, and the other reads folded (`reads`).
 */
export function foldStringNames(ast, captures = []) {
  const census = { names: 0, folded: 0, kept: 0, reads: 0 }
  let program = null
  for (const outer of outerFunctions(ast)) {
    program = outer.scope.getProgramParent()
    if (!t.isBlockStatement(outer.node.body) || dynamicScope(outer.node))
      continue
    for (const [key, value] of Object.entries(foldIn(outer, captures)))
      census[key] += value
  }
  // The folded keys and reads read no name now: the bindings' references as a fresh parse gives
  // them.
  if (census.folded || census.reads) program.crawl()
  return census
}
