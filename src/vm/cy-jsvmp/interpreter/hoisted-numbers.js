import traverse from '@babel/traverse'
import * as t from '@babel/types'

// An interpreter whose numbers stand in variables of a function around it:
// `(function () { var a = 7; ...; run = function (...) { ... } })()`. A minifier that puts each number back
// itself leaves the assignment alone.

const isNumbers = (node) =>
  t.isVariableDeclaration(node) &&
  node.declarations.every(
    ({ id, init }) => t.isIdentifier(id) && t.isNumericLiteral(init),
  )

const isNamedFunction = (node) =>
  t.isAssignmentExpression(node, { operator: '=' }) &&
  t.isIdentifier(node.left) &&
  t.isFunctionExpression(node.right)

const declare = ({ left, right }) =>
  t.functionDeclaration(left, right.params, right.body)

// The assignment that is all such a function does beside declaring numbers, or null.
function assignedIn(statement) {
  const call = statement.expression
  const fn = t.isCallExpression(call) && call.callee
  if (!t.isFunctionExpression(fn)) return null
  if (fn.params.length + call.arguments.length > 0) return null
  const { body } = fn.body
  const assignment = body.at(-1)?.expression
  const fits =
    body.length > 1 &&
    body.slice(0, -1).every(isNumbers) &&
    isNamedFunction(assignment)
  return fits ? assignment : null
}

/**
 * Puts each number back where its variable is read, in place, and declares the interpreter without the
 * function around it. A variable that is written stays one, and with it the whole function.
 */
export function restoreNumbers(ast) {
  const { body } = ast.program
  const index = body.findIndex(assignedIn)
  if (index < 0) {
    const bare = body.findIndex((node) => isNamedFunction(node.expression))
    if (bare >= 0) body[bare] = declare(body[bare].expression)
    return
  }
  const interpreter = declare(assignedIn(body[index]))
  let bindings
  traverse(ast, {
    FunctionExpression(path) {
      if (path.node !== body[index].expression.callee) return
      bindings = Object.values(path.scope.bindings)
      path.stop()
    },
  })
  const read = bindings.filter(({ referenced }) => referenced)
  if (!read.every(({ constant }) => constant)) return
  for (const { path, referencePaths } of read)
    for (const { container, key } of referencePaths)
      container[key] = t.numericLiteral(path.node.init.value)
  body[index] = interpreter
}
