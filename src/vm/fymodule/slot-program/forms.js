import * as t from '@babel/types'
import { declines } from '../../decline.js'

// The expression forms the slot program's lowering shares: its operator sets, a member's key, a
// literal's value, the refusal of a form it does not lower.

const { decline } = declines('fymodule-frontend')

// The compound assignments: `x op= y` is `x = x op y`, `x` read before `y`.
export const COMPOUND = new Map(
  ['+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>'].map(
    (op) => [`${op}=`, op],
  ),
)

export const unsupported = (node) =>
  decline(
    'slot-program-expression',
    `An expression form not lowered: ${node.type}`,
  )

export function memberKey(node) {
  if (node.computed) return node.property
  if (t.isIdentifier(node.property)) return t.stringLiteral(node.property.name)
  return unsupported(node)
}

export const NOT_LITERAL = Symbol('not a literal')

// The value a literal writes: a string, number, Boolean, null, `void 0`, a negated number.
export function literalValue(node) {
  if (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node)
  )
    return node.value
  if (t.isNullLiteral(node)) return null
  if (
    t.isUnaryExpression(node, { operator: 'void' }) &&
    t.isNumericLiteral(node.argument)
  )
    return undefined
  if (
    t.isUnaryExpression(node, { operator: '-' }) &&
    t.isNumericLiteral(node.argument)
  )
    return -node.argument.value
  return NOT_LITERAL
}
