import * as t from '@babel/types'
import { BINARY } from '../syntax/operators.js'

// An island interpreter's dispatch: the loop body's fetch, evaluated to find the flag names (a
// name holding `word & bit`, however the fetch spells it) and the operand names (the later reads
// of the bytecode, in order), and the dispatch statement, a labeled try whose block decides the
// handler by the flags. A handler for one flag word is that block with every flag test decided.

// Values in the fetch: 'W' the word, a number, `W&k`, `~W&k` (its complement), or null.
class Fetch {
  constructor(bytecode) {
    this.bytecode = bytecode
    this.env = new Map()
    this.word = null
    this.operands = []
  }

  assign(name, right) {
    let value
    const reads =
      t.isMemberExpression(right) &&
      t.isIdentifier(right.object, { name: this.bytecode })
    if (reads) {
      this.value(right.property)
      if (this.word) {
        this.operands.push(name)
        value = null
      } else {
        this.word = name
        value = 'W'
      }
    } else value = this.value(right)
    this.env.set(name, value)
    return value
  }

  binary(node) {
    const a = this.value(node.left)
    const b = this.value(node.right)
    if (node.operator === '&') {
      if (a === 'W' && typeof b === 'number') return `W&${b}`
      return typeof a === 'string' && a === b ? a : null
    }
    const numbers = typeof a === 'number' && typeof b === 'number'
    return numbers && Object.hasOwn(BINARY, node.operator)
      ? BINARY[node.operator](a, b)
      : null
  }

  value(node) {
    if (t.isNumericLiteral(node)) return node.value
    if (t.isIdentifier(node)) return this.env.get(node.name) ?? null
    if (
      t.isAssignmentExpression(node, { operator: '=' }) &&
      t.isIdentifier(node.left)
    )
      return this.assign(node.left.name, node.right)
    if (t.isSequenceExpression(node))
      return node.expressions.reduce((_, x) => this.value(x), null)
    if (t.isBinaryExpression(node)) return this.binary(node)
    if (t.isUnaryExpression(node, { operator: '~' })) {
      const a = this.value(node.argument)
      if (typeof a !== 'string') return null
      return a.startsWith('~') ? a.slice(1) : `~${a}`
    }
    if (t.isMemberExpression(node)) {
      this.value(node.object)
      if (node.computed) this.value(node.property)
    }
    return null
  }

  statement(s) {
    if (t.isExpressionStatement(s)) this.value(s.expression)
    if (t.isVariableDeclaration(s))
      for (const d of s.declarations)
        if (d.init && t.isIdentifier(d.id)) this.assign(d.id.name, d.init)
  }
}

/**
 * The dispatch of an island, or `{ refusal }`: `{ word, operands, flags, block, handler, label }`
 * with `flags` a Map from name to bit, `operands` the three operand names, `block` the dispatch
 * try's block and `handler` its catch clause.
 */
export function readDispatch(island) {
  const loop = island.interpreter.body.body.find((s) => t.isWhileStatement(s))
  const body = t.isBlockStatement(loop?.body) ? loop.body.body : null
  if (!body) return { refusal: 'island-dispatch' }
  const at = body.findIndex(
    (s) => t.isLabeledStatement(s) && t.isTryStatement(s.body),
  )
  if (at === -1) return { refusal: 'island-dispatch' }
  const fetch = new Fetch(island.bytecode)
  for (const s of body.slice(0, at)) fetch.statement(s)
  const flags = new Map()
  for (const [name, v] of fetch.env)
    if (typeof v === 'string' && /^W&\d+$/.test(v))
      flags.set(name, Number(v.slice(2)))
  if (!fetch.word || fetch.operands.length !== 3 || !flags.size)
    return { refusal: 'island-dispatch' }
  const statement = body[at]
  return {
    word: fetch.word,
    operands: fetch.operands,
    flags,
    block: statement.body.block,
    handler: statement.body.handler,
    label: statement.label.name,
    tail: body.slice(at + 1),
  }
}

// A flag test's decided value, or null.
function decided(node, values) {
  if (t.isIdentifier(node) && values.has(node.name))
    return { value: values.get(node.name) }
  if (t.isUnaryExpression(node, { operator: '!' })) {
    const inner = decided(node.argument, values)
    return inner && { value: !inner.value }
  }
  return null
}

// One node with its flag tests decided (its children already are).
function decideNode(n, values) {
  if (t.isIfStatement(n) || t.isConditionalExpression(n)) {
    const k = decided(n.test, values)
    if (!k) return n
    if (k.value) return n.consequent
    return n.alternate ?? t.emptyStatement()
  }
  if (t.isLogicalExpression(n) && n.operator !== '??') {
    const k = decided(n.left, values)
    if (!k) return n
    if (n.operator === '&&') return k.value ? n.right : t.booleanLiteral(false)
    return k.value ? t.booleanLiteral(true) : n.right
  }
  if (t.isExpressionStatement(n) && t.isBooleanLiteral(n.expression))
    return t.emptyStatement()
  if (t.isBlockStatement(n))
    n.body = n.body.filter((s) => !t.isEmptyStatement(s))
  return n
}

function decide(n, values) {
  if (!n || typeof n.type !== 'string') return n
  for (const key of t.VISITOR_KEYS[n.type] ?? []) {
    const value = n[key]
    if (Array.isArray(value)) n[key] = value.map((v) => decide(v, values))
    else if (value) n[key] = decide(value, values)
  }
  return decideNode(n, values)
}

/** The dispatch block for flag word `word`: a copy with every flag test decided. */
export function specializeHandler(dispatch, word) {
  const values = new Map(
    [...dispatch.flags].map(([name, bit]) => [name, (word & bit) !== 0]),
  )
  return decide(t.cloneNode(dispatch.block, true, true), values)
}
