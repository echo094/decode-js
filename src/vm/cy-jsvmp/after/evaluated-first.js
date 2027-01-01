import * as t from '@babel/types'

// Whether a read can be exchanged for an update of another variable in place: what is evaluated before
// it must not tell the difference.

// The expression a statement evaluates first, by the field that holds it.
export const FIRST_FIELD = {
  ExpressionStatement: 'expression',
  ReturnStatement: 'argument',
  ThrowStatement: 'argument',
  IfStatement: 'test',
  SwitchStatement: 'discriminant',
}

const FOUND = 'found'
const PASSED = 'passed'
const BLOCKED = 'blocked'

// Expressions whose parts are all evaluated, in the order Babel lists them.
const IN_ORDER = new Set([
  'ArrayExpression',
  'BinaryExpression',
  'CallExpression',
  'MemberExpression',
  'NewExpression',
  'ObjectExpression',
  'ObjectProperty',
  'SequenceExpression',
  'UnaryExpression',
])
// Expressions whose first part is always evaluated, and the rest perhaps.
const FIRST = {
  ConditionalExpression: 'test',
  LogicalExpression: 'left',
}
// These run no code and read no variable.
const isInert = (node) =>
  t.isLiteral(node) || t.isThisExpression(node) || t.isFunctionExpression(node)

const mentions = (node, isTarget) => {
  let found = false
  t.traverseFast(node, (child) => {
    if (isTarget(child)) found = true
  })
  return found
}

function parts(node) {
  if (t.isAssignmentExpression(node, { operator: '=' })) {
    const { left, right } = node
    if (t.isIdentifier(left)) return [right]
    return [left.object, ...(left.computed ? [left.property] : []), right]
  }
  if (!IN_ORDER.has(node.type)) return null
  return t.VISITOR_KEYS[node.type]
    .filter((key) => node.computed || !['property', 'key'].includes(key))
    .flatMap((key) => node[key] ?? [])
}

function search(node, temporary, target) {
  if (t.isIdentifier(node, { name: temporary })) return FOUND
  if (target.nodes.has(node)) return BLOCKED
  if (t.isIdentifier(node)) return PASSED
  if (isInert(node)) return PASSED
  if (FIRST[node.type]) {
    const first = search(node[FIRST[node.type]], temporary, target)
    if (first !== PASSED) return first
    return mentions(node, (child) => t.isIdentifier(child, { name: temporary }))
      ? BLOCKED
      : target.private && !mentions(node, (child) => target.nodes.has(child))
        ? PASSED
        : BLOCKED
  }
  for (const part of parts(node) ?? []) {
    const result = search(part, temporary, target)
    if (result !== PASSED) return result
  }
  // What is left is the node's own effect: a call, a getter, a conversion or a write.
  return parts(node) && target.private ? PASSED : BLOCKED
}

/**
 * Whether `node` evaluates the variable `temporary` for certain, and nothing before it that could read,
 * write or observe the target. `target.nodes` holds the nodes that are the target; `target.private` says that only
 * direct mentions reach it, as they do a variable no other function uses.
 */
export function evaluatedFirst(node, temporary, target) {
  return search(node, temporary, target) === FOUND
}
