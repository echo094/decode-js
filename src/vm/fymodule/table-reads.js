import * as t from '@babel/types'
import { isWrittenPath } from './host-names/writes.js'
import { CallForms } from './call-forms.js'
import { provedOrder } from './getter-order.js'
import { holderOf } from './held-functions.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { Evaluation, OPAQUE, attempt } from './string-evaluator.js'
import { nodesUnder } from './syntax/walks.js'

// The reads of the decoded string tables, written as the strings they read: a read `T[K]` with a
// literal index, and a call of a getter, a function whose body, evaluated with the call's
// arguments, returns `T[i]`. A table's reads fold only where nothing writes it again (each use is a
// read of a member) and no read can run before its write.

/**
 * Whether the mention at `path` reads a member of it and nothing else: not written, updated,
 * deleted or called.
 */
export function memberRead(path) {
  const member = path.parentPath
  if (!member.isMemberExpression() || path.key !== 'object') return false
  const up = member.parentPath
  if (isWrittenPath(member)) return false
  if (up.isUnaryExpression({ operator: 'delete' })) return false
  if (
    (up.isCallExpression() || up.isOptionalCallExpression()) &&
    member.key === 'callee'
  )
    return false
  return true
}

// Whether the table `binding` is only read, by members, after its one write.
function onlyRead(binding) {
  return binding.referencePaths.every(memberRead)
}

/**
 * Whether the evaluator may run the function `fn` (a path): identifier parameters, neither async
 * nor a generator, holding no function, reading neither `this` nor `arguments`.
 */
export function plainFunction(fn) {
  if (fn.node.async || fn.node.generator) return false
  if (!fn.node.params.every((p) => t.isIdentifier(p))) return false
  return !nodesUnder(fn.node.body).some(
    (node) =>
      t.isFunction(node) ||
      t.isThisExpression(node) ||
      t.isIdentifier(node, { name: 'arguments' }),
  )
}

// The getter candidate holding the read `path` of a table: a plain function held by a name written
// once; `{ fn, binding }`, or null.
function getterOf(path) {
  const fn = path.getFunctionParent()
  if (!fn || !plainFunction(fn)) return null
  const binding = holderOf(fn)
  return binding ? { fn, binding } : null
}

// An argument's value for the evaluation: a literal's, else opaque; null when evaluating the
// argument could run code or throw (anything but a literal or a bound name).
function argument(node, scope) {
  if (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node)
  )
    return { value: node.value }
  if (t.isNullLiteral(node)) return { value: null }
  if (t.isIdentifier(node) && scope.getBinding(node.name))
    return { value: OPAQUE }
  return null
}

// The string the call `form` of the getter `getter` returns, or null: its body evaluated with the
// call's arguments, the tables of `tables` (a Map from binding to array) read by their names.
function callValue(form, getter, tables) {
  const { fn } = getter
  const args = form.call.node.arguments
  const scope = form.call.scope
  if (args.some((a) => t.isSpreadElement(a))) return null
  const values = args.map((a) => argument(a, scope))
  if (values.some((v) => !v)) return null
  const names = new Map()
  fn.node.params.forEach((p, k) => names.set(p.name, values[k]?.value))
  for (const [binding, array] of tables)
    if (fn.scope.getBinding(binding.identifier.name) === binding)
      names.set(binding.identifier.name, array)
  const evaluation = new Evaluation(names)
  const ran = attempt(evaluation, 'block', fn.node.body.body)
  if (!ran?.result || typeof ran.result.returned !== 'string') return null
  const own = [...evaluation.writes].every(
    (name) =>
      isFunctionVariable(fn.scope.getOwnBinding(name)) ||
      fn.scope.getOwnBinding(name)?.kind === 'param',
  )
  return own ? ran.result.returned : null
}

// Folds the literal-index reads of the table `binding` (its value `array`): each read `T[K]` with
// an entry at `K` becomes it; a literal-index read without one is kept. Returns `{ folded, kept }`.
function foldReads(binding, array) {
  let folded = 0
  let kept = 0
  for (const path of [...binding.referencePaths]) {
    const member = path.parentPath
    const key = member.node.property
    if (!member.node.computed || !t.isNumericLiteral(key)) continue
    if (typeof array[key.value] !== 'string' || !Number.isInteger(key.value)) {
      kept++
      continue
    }
    member.replaceWith(t.stringLiteral(array[key.value]))
    folded++
  }
  return { folded, kept }
}

// Folds the calls of the getters of the tables `tables` (a Map from binding to array). A getter
// is a function some call of which returns a string of a table; its calls are decided first, on
// the tree as found, then written. A call of a getter the evaluation refuses is kept. Returns
// `{ folded, kept }`.
function foldGetters(tables, forms) {
  const candidates = new Map()
  for (const [binding] of tables)
    for (const path of binding.referencePaths) {
      const getter = getterOf(path)
      if (getter) candidates.set(getter.binding, getter)
    }
  const census = { folded: 0, kept: 0 }
  for (const getter of candidates.values()) {
    const calls = getter.binding.referencePaths
      .map((mention) => forms.formOf(mention))
      .filter((form) => form?.kind === 'direct')
      .map((form) => ({ form, value: callValue(form, getter, tables) }))
    const folded = calls.filter(({ value }) => value !== null)
    if (!folded.length) continue
    census.kept += calls.length - folded.length
    census.folded += folded.length
    for (const { form, value } of folded)
      form.call.replaceWith(t.stringLiteral(value))
  }
  return census
}

/**
 * Folds the reads of the tables `written` of the outer function `fn` (each `{ binding, value }`,
 * found by `decodeTables`) where the table is only read and no read can run before its write;
 * `captures` name the bound `call` and `bind`. Returns `{ getters, reads }`, each `{ folded, kept }`.
 */
export function foldTableReads(fn, written, captures) {
  fn.scope.getProgramParent().crawl()
  const located = []
  for (const table of written) {
    const binding = fn.scope.getOwnBinding(table.name)
    const write =
      binding?.path.isVariableDeclarator() && binding.path.node.init
        ? binding.path
        : binding?.constantViolations[0]
    const statement = write?.find((p) => p.parentPath?.node === fn.node.body)
    if (!statement || !onlyRead(binding)) continue
    located.push({ binding, statement, write: write.node, value: table.value })
  }
  const proved = provedOrder(fn, located, captures)
  const tables = new Map(
    located
      .filter((l) => proved.has(l.binding))
      .map((l) => [l.binding, l.value]),
  )
  const getters = foldGetters(tables, new CallForms(captures))
  fn.scope.getProgramParent().crawl()
  const reads = { folded: 0, kept: 0 }
  for (const [binding, array] of tables) {
    const fresh = fn.scope.getOwnBinding(binding.identifier.name)
    const { folded, kept } = foldReads(fresh, array)
    reads.folded += folded
    reads.kept += kept
  }
  return { getters, reads }
}
