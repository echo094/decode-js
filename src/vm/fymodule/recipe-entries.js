import * as t from '@babel/types'
import { elementWrite } from './getter-order.js'
import { evaluatedBefore } from './fold-order.js'
import { alwaysWrites } from './string-tables.js'
import { Evaluation, attempt } from './string-evaluator.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { memberRead } from './table-reads.js'
import { nodesUnder } from './syntax/walks.js'

// The recipes' entries and their order. A recipe array is a variable of the outer function written
// whole once, `[]`, by a statement of its body, then by elements: `R[N] = e`, `N` a number literal,
// `e` an array literal of literals or a name written `[]` once and pushed onto. Every other mention
// reads a member. An entry is known when every write of its index writes one value. A read of an
// entry is proved when the entry is written before it: in the outer function's quiet prefix (no
// code that can read the array runs there), or by the read's own function in a statement that
// always runs before the read.

// Whether, whenever the child `to` of `parent` runs, its child `from` ran before: an earlier item
// of one list (statements, a sequence's items, declarators, arguments; a switch's cases are no
// such list), a logical's left side, a test before its arms or its loop's body, a `for`'s init, or
// an operand an expression evaluates whole before it reaches `to`.
function ordered(parent, from, to) {
  if (parent.isSwitchStatement()) return false
  if (from.listKey && from.listKey === to.listKey) return from.key < to.key
  if (parent.isLogicalExpression()) return from.key === 'left'
  if (parent.isConditionalExpression() || parent.isIfStatement())
    return from.key === 'test'
  if (parent.isWhileStatement()) return from.key === 'test'
  if (parent.isForStatement())
    return from.key === 'init' || (from.key === 'test' && to.key !== 'init')
  if (parent.isStatement()) return false
  return Boolean(evaluatedBefore(parent.node, to.node)?.includes(from.node))
}

// Whether running `from` always runs the write `write` under it.
function runsWhole(from, write) {
  if (from.isStatement()) return alwaysWrites(from.node, write.node)
  return evaluatedBefore(from.node, write.node) !== null
}

/**
 * Whether the write `write` (a path: a declarator or an assignment) always runs before the path
 * `site`, both in one function: at the node holding both, the child holding the write runs before
 * the child holding the site whenever that one runs, and runs the write whole.
 */
export function alwaysBefore(write, site) {
  if (write.getFunctionParent()?.node !== site.getFunctionParent()?.node)
    return false
  const above = new Set()
  for (let p = write; p; p = p.parentPath) above.add(p.node)
  if (above.has(site.node)) return false
  let to = site
  while (to.parentPath && !above.has(to.parentPath.node)) to = to.parentPath
  const parent = to.parentPath
  if (!parent || parent.node === write.node) return false
  let from = write
  while (from.parentPath.node !== parent.node) from = from.parentPath
  return ordered(parent, from, to) && runsWhole(from, write)
}

/** The writes of `binding`: its declarator when it has a value, then its constant violations. */
export function writesOf(binding) {
  const init = binding.path.isVariableDeclarator() && binding.path.node.init
  return [...(init ? [binding.path] : []), ...binding.constantViolations]
}

/** The path of the value the write `write` (a declarator or `=` assignment) writes, or null. */
export function writtenValue(write) {
  if (write.isVariableDeclarator()) return write.get('init')
  if (write.isAssignmentExpression({ operator: '=' })) return write.get('right')
  return null
}

const writesAny = (node) => {
  return nodesUnder(node).some(
    (n) => t.isAssignmentExpression(n) || t.isUpdateExpression(n),
  )
}

/**
 * The names evaluating `node` writes, when each is a `name = e` that always runs and whose own
 * value writes nothing, on a member's object or key or an operator's operand (`(o = R[N])[0]`):
 * those assignments, in the order they run; an empty list when it writes nothing; null otherwise.
 */
export function chainWrites(node) {
  const out = []
  const walk = (n) => {
    if (t.isAssignmentExpression(n)) {
      if (n.operator !== '=' || !t.isIdentifier(n.left) || writesAny(n.right))
        return false
      out.push(n)
      return true
    }
    if (t.isMemberExpression(n))
      return walk(n.object) && (!n.computed || walk(n.property))
    if (t.isBinaryExpression(n)) return walk(n.left) && walk(n.right)
    return !writesAny(n)
  }
  return walk(node) ? out : null
}

const emptyArray = (path) =>
  path?.isArrayExpression() && path.node.elements.length === 0

/**
 * The recipe arrays of the outer function `fn`: each `{ binding, whole, writes, reads }`, its
 * binding, the path of its whole write, the paths of its element writes (assignments) and of its
 * member reads.
 */
export function recipeArrays(fn) {
  const found = []
  for (const binding of Object.values(fn.scope.bindings)) {
    if (!isFunctionVariable(binding)) continue
    const whole = writesOf(binding)
    if (whole.length !== 1 || !emptyArray(writtenValue(whole[0]))) continue
    const writes = binding.referencePaths.filter(elementWrite)
    const reads = binding.referencePaths.filter((p) => !elementWrite(p))
    if (!writes.length || !reads.every(memberRead)) continue
    found.push({
      binding,
      whole: whole[0],
      writes: writes.map((p) => p.parentPath.parentPath),
      reads: reads.map((p) => p.parentPath),
    })
  }
  return found
}

/**
 * Whether the value of the expression at `path` goes nowhere: a statement's expression, or a
 * sequence's item other than a last one whose sequence's value is used.
 */
export function valueUnused(path) {
  const parent = path.parentPath
  if (parent.isExpressionStatement()) return true
  if (!parent.isSequenceExpression()) return false
  return (
    path.key < parent.node.expressions.length - 1 ||
    parent.parentPath.isExpressionStatement()
  )
}

// The call `x[…](…)` of which the expression at `path` is the callee's object, or null.
function callOn(path) {
  const call = path.parentPath.parentPath
  return path.key === 'object' &&
    call?.isCallExpression() &&
    call.node.callee === path.parent
    ? call
    : null
}

/**
 * The parts of a fresh array the variable `binding` holds: `{ whole, pushes, embedded }`, its one
 * whole write (`[]`), the calls on it (`x[P](…)`, the whole write's own value's call first when it
 * has one, `embedded`), in source order; `others` its mentions that are neither. Null when its
 * write is not one `[]` or its own value goes elsewhere.
 */
function freshArray(binding) {
  const writes = writesOf(binding)
  if (writes.length !== 1 || !emptyArray(writtenValue(writes[0]))) return null
  const whole = writes[0]
  const pushes = []
  const others = []
  for (const ref of binding.referencePaths) {
    const call = callOn(ref)
    if (call) pushes.push(call)
    else others.push(ref)
  }
  let embedded = false
  if (whole.isAssignmentExpression() && !valueUnused(whole)) {
    const call = callOn(whole)
    if (!call) return null
    pushes.push(call)
    embedded = true
  }
  pushes.sort((a, b) => a.node.start - b.node.start)
  return { whole, pushes, embedded, others }
}

// The value of a fresh array `name` is written once and pushed onto before the write `write`
// reads it: its whole write, its pushes in order, each always before the next and the last before
// `write`, evaluated over `names`; null when another mention or order shows otherwise.
function pushedValue(name, write, names) {
  const binding = name.scope.getBinding(name.node.name)
  const fresh = binding && freshArray(binding)
  if (!fresh || fresh.others.length !== 1 || fresh.others[0] !== name)
    return null
  const chain = [
    ...(fresh.embedded ? [] : [fresh.whole]),
    ...fresh.pushes,
    write,
  ]
  for (let k = 1; k < chain.length; k++)
    if (!alwaysBefore(chain[k - 1], chain[k])) return null
  const array = []
  const evaluation = new Evaluation(
    new Map([...names, [name.node.name, array]]),
  )
  for (const push of fresh.pushes)
    if (!attempt(evaluation, 'value', push.node)) return null
  if ([...evaluation.writes].some((w) => w !== name.node.name)) return null
  return evaluation.values.get(name.node.name) ?? array
}

/**
 * The parts holding the items the element write `write` writes: its array literal, or the calls
 * pushing onto the fresh array it writes; empty when it writes neither.
 */
export function entryParts(write) {
  const value = write.get('right')
  if (value.isArrayExpression()) return [value]
  if (!value.isIdentifier()) return []
  const binding = value.scope.getBinding(value.node.name)
  return (binding && freshArray(binding)?.pushes) ?? []
}

const literalEntry = (value) =>
  Array.isArray(value) &&
  value.every((v) => typeof v === 'string' || typeof v === 'number')

/**
 * The value the element write `write` (an assignment path) writes: an array of strings and
 * numbers, or null. `names` are the values known at the write: constants, and the names its items
 * read.
 */
export function entryValue(write, names) {
  const value = write.get('right')
  let array = null
  if (value.isArrayExpression()) {
    const ran = attempt(new Evaluation(names), 'value', value.node)
    array = ran?.result ?? null
  } else if (value.isIdentifier()) array = pushedValue(value, write, names)
  return literalEntry(array) ? array : null
}

/**
 * The entries known: a Map from index to value, where every write of the index (`writes`, each
 * `{ index, value }`) writes one value.
 */
export function knownEntries(writes) {
  const out = new Map()
  const unknown = new Set()
  for (const { index, value } of writes) {
    if (!value || unknown.has(index)) {
      unknown.add(index)
      out.delete(index)
    } else if (!out.has(index)) out.set(index, value)
    else if (JSON.stringify(out.get(index)) !== JSON.stringify(value)) {
      unknown.add(index)
      out.delete(index)
    }
  }
  return out
}
