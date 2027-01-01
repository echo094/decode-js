import * as t from '@babel/types'

// The copies of other operations an encoder puts beside a handler's own. A copy makes all its stack calls
// through a method that leaves the stack as it is, so it computes only with what that method returns.

const isCallOf = (node, stack, methods) =>
  t.isCallExpression(node) &&
  t.isMemberExpression(node.callee, { computed: false }) &&
  t.isIdentifier(node.callee.object, { name: stack }) &&
  methods.has(node.callee.property.name)

const isPlainAssignment = (node) =>
  t.isAssignmentExpression(node, { operator: '=' }) && t.isIdentifier(node.left)

// Whether an expression computes with registers of `made` and nothing else.
function computesWith(node, made) {
  if (t.isIdentifier(node)) return made.has(node.name)
  return (
    t.isBinaryExpression(node) &&
    computesWith(node.left, made) &&
    computesWith(node.right, made)
  )
}

const flat = (statements) =>
  statements.flatMap((node) =>
    t.isBlockStatement(node) ? flat(node.body) : [node],
  )

function withoutDecoy(statements, stack, idle) {
  const made = new Set()
  const own = statements.filter(({ expression }) => {
    if (isCallOf(expression, stack, idle)) return false
    if (!isPlainAssignment(expression)) return true
    const { left, right } = expression
    if (isCallOf(right, stack, idle) || computesWith(right, made)) {
      made.add(left.name)
      return false
    }
    made.delete(left.name)
    return true
  })
  // A `debugger` calls nothing, so its copy shows only by what stands beside it.
  const rest = own.filter((node) => !t.isDebuggerStatement(node))
  return rest.length > 0 ? rest : own.slice(0, 1)
}

/**
 * Takes the copies out of the handlers of `dispatch`, in place. `idle` holds the methods of `stack` that
 * change nothing; an interpreter that calls none of them has no copies.
 */
export function removeDecoys(dispatch, stack, idle) {
  let called = false
  t.traverseFast(dispatch, (node) => {
    if (isCallOf(node, stack, idle)) called = true
  })
  if (!called) return
  for (const { consequent } of dispatch.cases)
    for (const block of consequent)
      if (t.isBlockStatement(block))
        block.body = withoutDecoy(flat(block.body), stack, idle)
}
