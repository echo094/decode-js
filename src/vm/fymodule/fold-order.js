import * as t from '@babel/types'
import { childNodes, contains } from './syntax/walks.js'

// The order proofs of the temporaries' fold: what a statement evaluates before a read, and whether
// a temporary's value and that part of its use run in either order to the same effect. A register's
// fold needs only the first (the island compiler's order and JavaScript's agree on its programs); a
// host temporary's needs both, since nothing but the code shows its order.

/**
 * Whether evaluating `node` always evaluates `target`: false when `target` sits on a logical's
 * right side, a conditional's arm or in a nested function, or is not under `node`.
 */
export function alwaysReaches(node, target) {
  return evaluatedBefore(node, target) !== null
}

// The object a member evaluates, then its key where that is computed.
const memberParts = ({ object, computed, property }) =>
  computed ? [object, property] : [object]

// The children of `node` that run whenever it runs, in evaluation order. An assignment to a member
// evaluates the member's object and key, then the value; a compound assignment to a name reads the
// name first.
function alwaysEvaluated(node) {
  if (t.isLogicalExpression(node)) return [node.left]
  if (t.isConditionalExpression(node)) return [node.test]
  if (t.isOptionalMemberExpression(node) || t.isOptionalCallExpression(node))
    return []
  if (t.isAssignmentExpression(node)) {
    const { operator, left, right } = node
    if (t.isMemberExpression(left)) return [...memberParts(left), right]
    const readsName = operator !== '=' && t.isIdentifier(left)
    return readsName ? [left, right] : [right]
  }
  if (t.isMemberExpression(node)) return memberParts(node)
  if (t.isObjectProperty(node))
    return [...(node.computed ? [node.key] : []), node.value]
  // A declarator evaluates its value; its name is a binding, which runs nothing.
  if (t.isVariableDeclarator(node)) return node.init ? [node.init] : []
  return childNodes(node)
}

/**
 * The subtrees `node` evaluates whole before it reaches `target`, in evaluation order, or null when
 * evaluating `node` does not always evaluate `target`.
 */
export function evaluatedBefore(node, target) {
  const before = []
  for (let at = node; at !== target; ) {
    if (!at || typeof at.type !== 'string' || t.isFunction(at)) return null
    const next = alwaysEvaluated(at).find((child) => {
      if (contains(child, target)) return true
      before.push(child)
      return false
    })
    if (!next) return null
    at = next
  }
  return before
}

// Operators that never convert their operands, so never run the program's code.
const inertUnary = new Set(['!', 'void', 'typeof'])
const inertBinary = new Set(['===', '!=='])
const primitive = (node) =>
  t.isStringLiteral(node) ||
  t.isNumericLiteral(node) ||
  t.isBooleanLiteral(node) ||
  t.isNullLiteral(node) ||
  t.isBigIntLiteral(node)

const running = new Set([
  'CallExpression',
  'OptionalCallExpression',
  'NewExpression',
  'MemberExpression',
  'OptionalMemberExpression',
  'TaggedTemplateExpression',
  'UpdateExpression',
  'SpreadElement',
  'AwaitExpression',
  'YieldExpression',
  'Import',
  'Super',
  'ObjectMethod',
])

// Nodes that can run the program's code, or throw, when evaluated: a call or construction, a member
// read or write, a coercing operator (a compound assignment's, an update's), an iteration, a class,
// a template's conversions.
function runsCode(node) {
  if (t.isUnaryExpression(node))
    return !inertUnary.has(node.operator) && !primitive(node.argument)
  if (t.isBinaryExpression(node))
    return (
      !inertBinary.has(node.operator) &&
      !(primitive(node.left) && primitive(node.right))
    )
  if (t.isTemplateLiteral(node)) return node.expressions.length > 0
  if (t.isAssignmentExpression(node))
    return !['=', '&&=', '||=', '??='].includes(node.operator)
  if (t.isObjectProperty(node)) return node.computed
  return running.has(node.type) || t.isClass(node)
}

/**
 * How a name read in `scope`, within the function at `fn`, is reached: `'local'` when only `fn`
 * itself reads or writes it (a variable or parameter of its own no nested function uses; a parameter
 * only where `fn` never mentions `arguments`, which aliases them), `'unbound'` when no binding
 * declares it (a global, whose read can throw), else `'outer'`, a name code elsewhere can write.
 */
function reachOf(name, scope, fn, mentionsArguments) {
  const binding = scope.getBinding(name)
  if (!binding) return 'unbound'
  const own =
    ['var', 'let', 'const', 'param'].includes(binding.kind) &&
    binding.scope.getFunctionParent() === fn.scope &&
    !(binding.kind === 'param' && mentionsArguments) &&
    [...binding.referencePaths, ...binding.constantViolations].every(
      (use) => use.getFunctionParent() === fn,
    )
  return own ? 'local' : 'outer'
}

/**
 * What evaluating `nodes` does, as the host order proof reads it: `{ reads, writes, outer, runs,
 * opaque }`. `reads` and `writes` are the names it reads and assigns; `outer`, whether it reads or
 * assigns a name other code can reach (`reachOf` not `'local'`, under `scope` in the function
 * `fn`); `runs`, whether it can run the program's code or throw (an unbound name's read throws);
 * `opaque`, a pattern assigned, which the proof does not read. A function made is inert: its body
 * runs later.
 */
export function effects(nodes, scope, fn, mentionsArguments) {
  const out = {
    reads: new Set(),
    writes: new Set(),
    outer: false,
    runs: false,
    opaque: false,
  }
  const name = (identifier, set) => {
    set.add(identifier.name)
    const reach = reachOf(identifier.name, scope, fn, mentionsArguments)
    if (reach !== 'local') out.outer = true
    if (reach === 'unbound') out.runs = true
  }
  const walk = (node, parent, grand) => {
    if (t.isFunction(node)) {
      if (t.isObjectMethod(node)) out.runs = true
      return
    }
    if (runsCode(node)) out.runs = true
    if (t.isIdentifier(node)) {
      // A subtree evaluated whole is an expression: its root name is a read.
      if (!parent || t.isReferenced(node, parent, grand)) name(node, out.reads)
      return
    }
    if (t.isAssignmentExpression(node) || t.isUpdateExpression(node)) {
      const target = node.left ?? node.argument
      if (t.isIdentifier(target)) {
        name(target, out.writes)
        if (node.operator !== '=') name(target, out.reads)
      } else if (!t.isMemberExpression(target)) out.opaque = true
      if (t.isAssignmentExpression(node)) {
        if (!t.isIdentifier(target)) walk(target, node, parent)
        walk(node.right, node, parent)
        return
      }
      if (!t.isIdentifier(target)) walk(target, node, parent)
      return
    }
    for (const child of childNodes(node)) walk(child, node, parent)
  }
  for (const node of nodes) walk(node, null, null)
  return out
}

const meet = (a, b) => [...a].some((name) => b.has(name))

/**
 * Whether evaluating `value` (the `effects` of a temporary's value) then `before` (of what its use
 * evaluates before the read) does what evaluating them the other way round does: neither writes a
 * name the other reads or writes; at most one can run code; and while one can, the other reaches no
 * name another function can and writes none (a throw would otherwise stop before or after the write).
 */
export function commutes(value, before) {
  if (value.opaque || before.opaque) return false
  if (value.runs && before.runs) return false
  if (
    meet(value.writes, before.reads) ||
    meet(value.writes, before.writes) ||
    meet(before.writes, value.reads)
  )
    return false
  const quiet = (side) => !side.outer && !side.writes.size
  if (value.runs && !quiet(before)) return false
  if (before.runs && !quiet(value)) return false
  return true
}
