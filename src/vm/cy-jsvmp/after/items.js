import * as t from '@babel/types'

// The items of a list are its statements, or the parts of a comma expression: they run one after the
// other.

/** The expression an item is, or the item itself when it is another statement. */
export const expressionOf = (item) =>
  t.isExpressionStatement(item) ? item.expression : item

/** The items `node` holds. */
export function itemsOf(node) {
  if (t.isSequenceExpression(node)) return node.expressions
  const list = t.isSwitchCase(node) ? node.consequent : node.body
  return Array.isArray(list) ? list : []
}
