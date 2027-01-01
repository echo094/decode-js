import * as t from '@babel/types'

// The spellings a minifier gives to what the encoder wrote another way: a comparison with its constant
// first, `undefined` as `void 0` or, in a loose comparison, as `null`.

const MIRRORED = Object.freeze({
  '===': '===',
  '!==': '!==',
  '==': '==',
  '!=': '!=',
  '<': '>',
  '>': '<',
  '<=': '>=',
  '>=': '<=',
})

const isVoid = (node) =>
  t.isUnaryExpression(node, { operator: 'void' }) &&
  t.isNumericLiteral(node.argument)
const isConstant = (node) =>
  t.isLiteral(node) ||
  (t.isUnaryExpression(node) && t.isNumericLiteral(node.argument))

/** Writes them in place as the encoder does. The data of the program is left as it is. */
export function restoreSpelling(tree) {
  t.traverseFast(tree, (node) => {
    if (t.isBinaryExpression(node) && MIRRORED[node.operator]) {
      const turned = isConstant(node.left) && !isConstant(node.right)
      if (turned) {
        ;[node.left, node.right] = [node.right, node.left]
        node.operator = MIRRORED[node.operator]
      }
      const isLoose = node.operator === '==' || node.operator === '!='
      if (
        isVoid(node.right) ||
        (turned && isLoose && t.isNullLiteral(node.right))
      )
        node.right = t.identifier('undefined')
    }
    if (t.isReturnStatement(node) && isVoid(node.argument)) node.argument = null
    if (t.isCallExpression(node))
      node.arguments = node.arguments.map((argument) =>
        isVoid(argument) ? t.identifier('undefined') : argument,
      )
  })
}
