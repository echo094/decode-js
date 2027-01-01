import * as t from '@babel/types'
import { expressionOf, itemsOf } from './items.js'

// The backend writes a value chosen by a condition as writes of one variable under an `if`, where it
// could not fold the parts. One write again: `r = a; if (r) r = b;` is `r = a && b;`, and
// `if (c) r = a; else r = b;` is `r = c ? a : b;`.

const isSkipped = (node) =>
  !node ||
  (t.isBlockStatement(node) && node.body.length === 0) ||
  (t.isUnaryExpression(node, { operator: 'void' }) &&
    t.isLiteral(node.argument))

const mentionsOf = (node, name) => {
  const found = []
  t.traverseFast(node, (child) => {
    if (t.isIdentifier(child, { name })) found.push(child)
  })
  return found
}

class ConditionalValues {
  constructor(unnamed, mentions, exposed) {
    this.unnamed = unnamed
    this.mentions = mentions
    this.exposed = exposed
  }

  // The assignment `r = value` that is all of `node`, a statement, a block or an expression.
  writeIn(node) {
    const item =
      t.isBlockStatement(node) && node.body.length === 1 ? node.body[0] : node
    const write = item && expressionOf(item)
    return t.isAssignmentExpression(write, { operator: '=' }) &&
      this.unnamed.has(write.left.name) &&
      !this.exposed.has(write.left.name)
      ? write
      : null
  }

  // `if (c) r = a; else r = b;`, as a write.
  choice({ test, consequent, alternate }) {
    const [write, other] = [this.writeIn(consequent), this.writeIn(alternate)]
    if (!write || write.left.name !== other?.left.name) return null
    this.mentions.drop(other.left)
    write.right = t.conditionalExpression(test, write.right, other.right)
    return write
  }

  // `r = a;` before `if (r) r = b;` or `if (!r) r = b;`: the first write takes both.
  extend(before, { test, consequent, alternate }) {
    const first = this.writeIn(before)
    if (!first) return false
    const { name } = first.left
    const negated = t.isUnaryExpression(test, { operator: '!' })
    const read = negated ? test.argument : test
    if (!t.isIdentifier(read, { name })) return false
    const [arm, skipped] = isSkipped(alternate)
      ? [consequent, alternate]
      : [alternate, consequent]
    const second = this.writeIn(arm)
    if (second?.left.name !== name || !isSkipped(skipped)) return false
    // The second value may read the first.
    if (mentionsOf(second.right, name).length) return false
    const operator = negated === (arm === consequent) ? '||' : '&&'
    first.right = t.logicalExpression(operator, first.right, second.right)
    this.mentions.drop(read)
    this.mentions.drop(second.left)
    return true
  }

  joinIn(list) {
    let joined = false
    for (let at = 0; at < list.length; at++) {
      const item = list[at]
      const conditional = expressionOf(item)
      if (
        !t.isIfStatement(conditional) &&
        !t.isConditionalExpression(conditional)
      )
        continue
      const write = this.choice(conditional)
      if (write)
        list[at] = t.isExpression(item) ? write : t.expressionStatement(write)
      else if (at > 0 && this.extend(list[at - 1], conditional))
        list.splice(at--, 1)
      else continue
      joined = true
    }
    return joined
  }
}

/**
 * The names mentioned both in the block of a `try` and outside it. What such a variable holds when the
 * block throws can be read.
 */
export function readAcrossTry(tree, unnamed) {
  const count = (node) => {
    const counts = new Map()
    t.traverseFast(node, ({ type, name }) => {
      if (type === 'Identifier' && unnamed.has(name))
        counts.set(name, (counts.get(name) ?? 0) + 1)
    })
    return counts
  }
  // The declaration does not read it.
  const all = count(tree)
  t.traverseFast(tree, (node) => {
    if (t.isVariableDeclarator(node) && all.has(node.id.name))
      all.set(node.id.name, all.get(node.id.name) - 1)
  })
  const names = new Set()
  t.traverseFast(tree, (node) => {
    if (!t.isTryStatement(node)) return
    for (const [name, inside] of count(node.block))
      if (inside !== all.get(name)) names.add(name)
  })
  return names
}

/**
 * Writes the values of the variables of `unnamed` chosen by a condition as `&&`, `||` and `?:`, in place.
 * `exposed` names the variables to leave. Returns whether anything changed.
 */
export function joinConditionalValues(tree, unnamed, mentions, exposed) {
  const values = new ConditionalValues(unnamed, mentions, exposed)
  let joined = false
  t.traverseFast(tree, (node) => {
    if (values.joinIn(itemsOf(node))) joined = true
  })
  return joined
}
