import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'

// The statements of a file that holds an encoded program without a function around it.

const isLiteral = (node) =>
  t.isArrayExpression(node) || t.isObjectExpression(node)
const isEmpty = (node) =>
  (t.isArrayExpression(node) && node.elements.length === 0) ||
  (t.isObjectExpression(node) && node.properties.length === 0)
const isAssignment = (node) => t.isAssignmentExpression(node, { operator: '=' })

function namesIn(node) {
  const names = new Set()
  t.traverseFast(node, (inner) => {
    if (t.isIdentifier(inner)) names.add(inner.name)
  })
  return names
}

// `if (typeof root !== 'undefined') root.a = root.b`, without the `typeof` where a minifier saw that root is
// declared, and `if (!this.root) { ... }`.
function preparesRoot({ test, consequent, alternate }, root) {
  if (alternate) return false
  if (t.isUnaryExpression(test, { operator: '!' })) {
    const { argument } = test
    return (
      t.isMemberExpression(argument, { computed: false }) &&
      t.isThisExpression(argument.object) &&
      namesIn(consequent).has(root)
    )
  }
  const { left } = test
  const tested = t.isUnaryExpression(left, { operator: 'typeof' })
    ? left.argument
    : left
  const [first, ...others] = consequent.body ?? [consequent]
  const inner = first?.expression
  return (
    t.isIdentifier(tested, { name: root }) &&
    others.length === 0 &&
    isAssignment(inner) &&
    [inner.left, inner.right].every((node) =>
      t.isIdentifier(node.object, { name: root }),
    )
  )
}

// `root._fetch = root.fetch`. Both are properties of the global object, so no renaming changes them.
const keepsFetch = ({ left, right }, root) =>
  [
    [left, '_fetch'],
    [right, 'fetch'],
  ].every(
    ([node, name]) =>
      t.isMemberExpression(node, { computed: false }) &&
      t.isIdentifier(node.object, { name: root }) &&
      t.isIdentifier(node.property, { name }),
  )

// `flag = 0`, `root.key = {}` or `[]`, the kept `fetch`, and a call of one of the program's functions on
// two members.
function bootsProgram(expression, root, functions, interpreter) {
  if (isAssignment(expression)) {
    const { left, right } = expression
    if (t.isIdentifier(left))
      return (
        t.isNumericLiteral(right, { value: 0 }) &&
        namesIn(interpreter).has(left.name)
      )
    return (
      keepsFetch(expression, root) ||
      (t.isIdentifier(left.object, { name: root }) && isEmpty(right))
    )
  }
  return (
    t.isCallExpression(expression) &&
    functions.has(expression.callee.name) &&
    expression.arguments.every((node) => t.isMemberExpression(node))
  )
}

/**
 * Puts the program's statements into one function, as the encoder's other edition ships them. Each
 * must be one the encoder writes: a declaration the program uses, a step of the boot, or the start.
 */
export function encloseProgram(program, interpreter) {
  const { body } = program
  const functions = new Set(
    body
      .filter((node) => t.isFunctionDeclaration(node))
      .map((node) => node.id.name),
  )
  const start = body.at(-1).expression
  const started = t.isIdentifier(start?.callee, { name: interpreter.id.name })
  const root =
    started && start.arguments.find((node) => t.isIdentifier(node))?.name
  const usedOutside = (node, name) =>
    body.some((other) => other !== node && namesIn(other).has(name))
  const belongs = (node) => {
    if (node.expression === start || node === interpreter) return true
    if (t.isFunctionDeclaration(node)) return usedOutside(node, node.id.name)
    if (t.isVariableDeclaration(node))
      return node.declarations.every(
        ({ id, init }) =>
          (isLiteral(init) || (!init && id.name === root)) &&
          usedOutside(node, id.name),
      )
    if (t.isIfStatement(node)) return preparesRoot(node, root)
    return bootsProgram(node.expression, root, functions, interpreter)
  }
  if (!root || !body.every(belongs))
    decline('not-cy-jsvmp', 'The file holds code beside the encoded program')
  const whole = t.functionExpression(null, [], t.blockStatement(body))
  program.body = [t.expressionStatement(t.callExpression(whole, []))]
}
