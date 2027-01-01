import * as t from '@babel/types'

// Assignments and sequences a minifier wrote inside an expression, taken out to statements before it. Only
// what moves without changing what any part of the expression reads is taken out.

const isConstant = (node) => t.isLiteral(node) && !t.isTemplateLiteral(node)

const isPlainCall = (node) =>
  t.isCallExpression(node) && !t.isMemberExpression(node.callee)

const runs = (node) =>
  t.isCallExpression(node) ||
  t.isNewExpression(node) ||
  t.isUpdateExpression(node) ||
  t.isAssignmentExpression(node) ||
  (t.isUnaryExpression(node) && node.operator === 'delete')

function some(nodes, accepts) {
  let found = false
  for (const node of nodes)
    t.traverseFast(node, (inner) => {
      if (accepts(inner)) found = true
    })
  return found
}

// Whether `passed`, evaluated before `statements` in the input, gives the same after them: names and
// literals the statements do not write, or the method of a name.
function isSteady(passed, statements) {
  if (passed.every(({ node }) => isConstant(node))) return true
  const written = new Set()
  t.traverseFast(t.blockStatement(statements), (node) => {
    const target = node.left ?? node.argument
    if (t.isIdentifier(target)) written.add(target.name)
  })
  const isMethod = (node) =>
    t.isMemberExpression(node, { computed: false }) &&
    t.isIdentifier(node.object)
  const fits = passed.every(
    ({ node, isCallee }) =>
      t.isIdentifier(node) ||
      isConstant(node) ||
      (t.isMemberExpression(node) && isCallee && isMethod(node)),
  )
  const nodes = passed.map(({ node }) => node)
  return (
    fits &&
    !some(nodes, (node) => t.isIdentifier(node) && written.has(node.name)) &&
    !some(statements, isPlainCall)
  )
}

// The parts of an expression that always run, in the order they do. An arm of `?:`, the right of `&&` and
// the body of a function may not run.
const PARTS = Object.freeze({
  BinaryExpression: ['left', 'right'],
  LogicalExpression: ['left'],
  ConditionalExpression: ['test'],
  UnaryExpression: ['argument'],
  MemberExpression: ['object', 'property'],
  CallExpression: ['callee', 'arguments'],
  NewExpression: ['callee', 'arguments'],
  ArrayExpression: ['elements'],
  SpreadElement: ['argument'],
})

function liftParts(node) {
  const before = []
  const passed = []
  const copy = { ...node }
  const take = (part, key) => {
    const isCallee = key === 'callee'
    const lifted = lift(part)
    if (lifted.before.length > 0) {
      if (!isSteady(passed, lifted.before)) return null
      before.push(...lifted.before)
    }
    passed.push({ node: lifted.node, isCallee })
    return lifted.node
  }
  for (const key of PARTS[node.type]) {
    if (key === 'property' && !node.computed) continue
    if (!Array.isArray(node[key])) {
      const part = take(node[key], key)
      if (!part) break
      copy[key] = part
      continue
    }
    copy[key] = [...node[key]]
    for (const [index, part] of node[key].entries()) {
      const taken = part && take(part, key)
      if (!taken) return { before, node: copy }
      copy[key][index] = taken
    }
  }
  return { before, node: copy }
}

/** `{ before, node }`: the statements that run first, and the expression that is left. */
export function lift(node) {
  if (t.isSequenceExpression(node)) {
    const last = lift(node.expressions.at(-1))
    const first = node.expressions.slice(0, -1)
    return {
      before: [
        ...first.map((part) => t.expressionStatement(part)),
        ...last.before,
      ],
      node: last.node,
    }
  }
  if (t.isAssignmentExpression(node) && t.isIdentifier(node.left)) {
    // Of two names that hold the value, the one it came from is what the encoder wrote.
    const isCopy = node.operator === '=' && t.isIdentifier(node.right)
    const held = isCopy ? node.right : node.left
    return {
      before: [t.expressionStatement(node)],
      node: t.identifier(held.name),
    }
  }
  return PARTS[node?.type] ? liftParts(node) : { before: [], node }
}

/** Whether evaluating the expression can do more than give a value. */
export const hasEffects = (node) => some([node], runs)
