import * as t from '@babel/types'
import { joinConditionalValues, readAcrossTry } from './conditional-values.js'
import { evaluatedFirst, FIRST_FIELD } from './evaluated-first.js'
import { expressionOf, itemsOf } from './items.js'

// A value the backend keeps in a variable of its own, read once by the statement after its write, is
// written where it is read: `r = f(x); return r;` is `return f(x);`. So is a value that is also stored:
// `r = f(x); a = r; if (r) ...` is `if (a = f(x)) ...`.

/** `[...arguments]`, the copy the backend makes of a function's arguments. */
export const isArgumentsCopy = (node) =>
  t.isArrayExpression(node) &&
  node.elements.length === 1 &&
  t.isSpreadElement(node.elements[0]) &&
  t.isIdentifier(node.elements[0].argument, { name: 'arguments' })

// The place of the one identifier `name` under `holder[key]`: `{ holder, key }`.
function placeOf(holder, key, name) {
  const node = holder[key]
  if (t.isIdentifier(node, { name })) return { holder, key }
  const children = Array.isArray(node)
    ? node.map((_, index) => [node, index])
    : (t.VISITOR_KEYS[node?.type] ?? []).map((each) => [node, each])
  for (const [parent, each] of children) {
    const place = placeOf(parent, each, name)
    if (place) return place
  }
  return null
}

// Every write `r = value` in a list, of a variable `r` in `unnamed`, by name: `{ list, item }`.
function writesOf(tree, unnamed) {
  const writes = new Map()
  t.traverseFast(tree, (node) => {
    const list = itemsOf(node)
    for (const item of list) {
      const expression = expressionOf(item)
      if (
        !t.isAssignmentExpression(expression, { operator: '=' }) ||
        !unnamed.has(expression.left.name)
      )
        continue
      const { name } = expression.left
      if (!writes.has(name)) writes.set(name, [])
      writes.get(name).push({ list, item })
    }
  })
  return writes
}

// A comma expression of one part is that part.
function unwrapSequences(tree) {
  const single = (node) =>
    t.isSequenceExpression(node) && node.expressions.length === 1
      ? single(node.expressions[0])
      : node
  t.traverseFast(tree, (node) => {
    for (const key of t.VISITOR_KEYS[node.type]) {
      const child = node[key]
      node[key] = Array.isArray(child) ? child.map(single) : single(child)
    }
  })
}

class SingleUses {
  constructor(mentions) {
    this.mentions = mentions
  }

  // Whether `value` runs nothing another expression could observe or change before the read, but for
  // the writes of a variable it reads.
  isPlain(value) {
    return (
      t.isLiteral(value) ||
      t.isThisExpression(value) ||
      t.isFunctionExpression(value) ||
      (t.isIdentifier(value) && Boolean(this.mentions.bindingOf(value)))
    )
  }

  // Whether evaluating `node`, an identifier before the read, could tell that `value` moved past it.
  couldTell(node, value, fn) {
    if (!t.isIdentifier(node)) return false
    const { mentions } = this
    if (this.isPlain(value)) {
      const read = mentions.bindingOf(value)
      return (
        !mentions.bindingOf(node) &&
        Boolean(read) &&
        mentions.writtenOutside(read, fn)
      )
    }
    const binding = mentions.bindingOf(node)
    if (!binding || mentions.writtenOutside(binding, fn)) return true
    const written = new Set(
      mentions
        .of(binding)
        .filter((each) => each.written)
        .map((each) => each.node),
    )
    let writes = false
    t.traverseFast(value, (child) => {
      if (written.has(child)) writes = true
    })
    return writes
  }

  // Whether `target`, evaluated before `value` and not after it, still names the same place.
  mayPrecede(target, value, fn) {
    if (!t.isMemberExpression(target)) return true
    const { object, property, computed } = target
    return [object, ...(computed ? [property] : [])].every((part) => {
      if (t.isMemberExpression(part)) {
        // A getter of the program could write the variable the value is.
        const read = this.mentions.bindingOf(value)
        return (
          this.isPlain(value) &&
          !(read && this.mentions.writtenOutside(read, fn)) &&
          this.mayPrecede(part, value, fn)
        )
      }
      return t.isIdentifier(part)
        ? !this.couldTell(part, value, fn)
        : t.isLiteral(part) || t.isThisExpression(part)
    })
  }

  // What a write leaves to its last read: `{ value, taken }`, `taken` the items that go then. A copy to
  // another place right after the write is part of the value.
  valueOf({ list, item }, copied, fn) {
    const { left, right } = expressionOf(item)
    if (isArgumentsCopy(right)) return null
    if (!copied) return { value: right, taken: [item] }
    const next = list[list.indexOf(item) + 1]
    const copy = expressionOf(next)
    if (
      !t.isAssignmentExpression(copy, { operator: '=' }) ||
      !t.isIdentifier(copy.right, { name: left.name }) ||
      !this.mayPrecede(copy.left, right, fn)
    )
      return null
    return { value: { ...copy, right }, taken: [item, next] }
  }

  // How a write goes: its value and the place in the next item that reads it, when it can stand there.
  readOf(write, copied) {
    const { list, item } = write
    const { left } = expressionOf(item)
    const { fn } = this.mentions
      .of(this.mentions.bindingOf(left))
      .find(({ node }) => node === left)
    const moved = this.valueOf(write, copied, fn)
    if (!moved) return null
    const { value, taken } = moved
    const at = list.indexOf(taken.at(-1)) + 1
    const next = list[at]
    const [holder, field] = t.isExpression(next)
      ? [list, at]
      : [next, FIRST_FIELD[next?.type]]
    if (!field || !holder[field]) return null
    const nodes = new Set()
    t.traverseFast(holder[field], (node) => {
      if (this.couldTell(node, value, fn)) nodes.add(node)
    })
    if (!evaluatedFirst(holder[field], left.name, { private: false, nodes }))
      return null
    const place = placeOf(holder, field, left.name)
    // `o.m` or `eval` as a callee gets a receiver or a scope that its value had not.
    const receives = t.isMemberExpression(value) || t.isIdentifier(value)
    if (place.key === 'callee' && receives && !this.isPlain(value)) return null
    // `typeof` hides that a global is missing, and `delete` takes a place.
    const { operator } = place.holder
    if (['typeof', 'delete'].includes(operator) && !this.isPlain(value))
      return null
    return { list, taken, value, place }
  }

  // Every write of the variable goes into the item that reads it, or none does.
  fold(writes) {
    const { left } = expressionOf(writes[0].item)
    const uses = this.mentions.uses(this.mentions.bindingOf(left)).length
    const copied = uses === 3 * writes.length
    if (!copied && uses !== 2 * writes.length) return false
    const reads = writes.map((write) => this.readOf(write, copied))
    if (reads.includes(null)) return false
    for (const { value, place } of reads) place.holder[place.key] = value
    for (const { list, taken } of reads)
      list.splice(list.indexOf(taken[0]), taken.length)
    return true
  }
}

/**
 * Writes each value of a variable of `unnamed` where it is read, when that is once, by the statement or
 * the part of a comma expression after its write, and nothing evaluated before it there can tell. A
 * store of the value in between goes with it, and a value chosen by a condition is one value first. Returns
 * the declarations of the variables that are gone.
 */
export function foldSingleUses(tree, unnamed, mentions) {
  const uses = new SingleUses(mentions)
  const gone = new Set()
  const exposed = readAcrossTry(tree, unnamed)
  // A value that moves can bring the write before it next to its read, or leave a branch of one write.
  for (let changed = true; changed; ) {
    changed = joinConditionalValues(tree, unnamed, mentions, exposed)
    for (const writes of writesOf(tree, unnamed).values()) {
      const { left } = expressionOf(writes[0].item)
      if (!uses.fold(writes)) continue
      gone.add(mentions.bindingOf(left).identifier)
      changed = true
    }
    unwrapSequences(tree)
  }
  return gone
}
