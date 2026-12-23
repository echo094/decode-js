import * as t from '@babel/types'
import { BINARY, KEEPS_LEFT, UNARY, primitive } from '../syntax/operators.js'

// The dispatcher's arithmetic, read statically: an expression over literals and names whose values
// are known (the state, the header's variables) evaluates to its constant, or to null when any
// part is not one. Nothing of the program runs: only these operators, on these values.

// No value is known: literals only.
const NOTHING_KNOWN = Object.freeze({
  state: null,
  value: undefined,
  names: new Map(),
})

// The known value of `node` as `{ value }`, or null: the state's, or a known name's.
function knownValue(node, known) {
  if (known.state && t.isNodesEquivalent(node, known.state))
    return { value: known.value }
  if (t.isIdentifier(node) && known.names.has(node.name))
    return { value: known.names.get(node.name) }
  return null
}

const EVALUATORS = Object.freeze({
  NumericLiteral: (node) => ({ value: node.value }),
  StringLiteral: (node) => ({ value: node.value }),
  BooleanLiteral: (node) => ({ value: node.value }),
  NullLiteral: () => ({ value: null }),
  UnaryExpression(node, known) {
    if (!Object.hasOwn(UNARY, node.operator)) return null
    const argument = evaluateConstant(node.argument, known)
    return argument && { value: UNARY[node.operator](argument.value) }
  },
  BinaryExpression(node, known) {
    if (!Object.hasOwn(BINARY, node.operator)) return null
    const left = evaluateConstant(node.left, known)
    const right = left && evaluateConstant(node.right, known)
    return right && { value: BINARY[node.operator](left.value, right.value) }
  },
  LogicalExpression(node, known) {
    const left = evaluateConstant(node.left, known)
    if (!left) return null
    return KEEPS_LEFT[node.operator](left.value)
      ? left
      : evaluateConstant(node.right, known)
  },
  ConditionalExpression(node, known) {
    const test = evaluateConstant(node.test, known)
    if (!test) return null
    return evaluateConstant(
      test.value ? node.consequent : node.alternate,
      known,
    )
  },
})

/**
 * The constant `node` evaluates to, as `{ value }`, or null. `known` is `{ state, value, names }`:
 * the state node and its value, and the values of names (a Map); it is read first for every node.
 */
export function evaluateConstant(node, known = NOTHING_KNOWN) {
  const given = knownValue(node, known)
  if (given) return primitive(given.value) ? given : null
  if (!Object.hasOwn(EVALUATORS, node.type)) return null
  const result = EVALUATORS[node.type](node, known)
  return result && primitive(result.value) ? result : null
}
