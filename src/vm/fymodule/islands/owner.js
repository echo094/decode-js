import * as t from '@babel/types'

// An island's owner, read by what it runs: the IIFE holding the island's data, its interpreter,
// the start call and the rethrow of what the interpreter gave up with. The decode writes the
// island's program in place of the IIFE, so every other statement must write only the owner's own
// names with values that act on nothing else: once the owner is gone, nothing can read them.

class OwnerRefusal extends Error {}

const refuse = (detail) => {
  throw new OwnerRefusal(detail)
}

// A name's value is a literal it holds, or OTHER.
const OTHER = Symbol('other')

function literalValue(node) {
  if (
    t.isLiteral(node) &&
    !t.isTemplateLiteral(node) &&
    !t.isRegExpLiteral(node)
  )
    return { v: t.isNullLiteral(node) ? null : node.value }
  if (
    t.isUnaryExpression(node, { operator: 'void' }) &&
    literalValue(node.argument)
  )
    return { v: undefined }
  if (
    t.isUnaryExpression(node, { operator: '-' }) &&
    t.isNumericLiteral(node.argument)
  )
    return { v: -node.argument.value }
  return null
}

const itemsOf = (statement) =>
  t.isSequenceExpression(statement.expression)
    ? statement.expression.expressions
    : [statement.expression]

// The target and value of a statement that is one assignment or one declarator.
function startParts(statement) {
  if (
    t.isExpressionStatement(statement) &&
    t.isAssignmentExpression(statement.expression, { operator: '=' })
  )
    return [statement.expression.left, statement.expression.right]
  if (
    t.isVariableDeclaration(statement, { kind: 'var' }) &&
    statement.declarations.length === 1
  )
    return [statement.declarations[0].id, statement.declarations[0].init]
  return []
}

class OwnerReader {
  constructor(island, names, frame) {
    this.island = island
    this.names = names
    this.frame = frame
    this.own = new Set()
    for (const s of island.owner.body.body) {
      if (t.isVariableDeclaration(s))
        for (const d of s.declarations) this.own.add(d.id.name)
      if (t.isFunctionDeclaration(s)) this.own.add(s.id.name)
    }
    this.values = new Map()
    this.kinds = new Map()
    this.start = null
  }

  ownName(node) {
    return t.isIdentifier(node) && this.own.has(node.name)
  }

  builtin(callee, name) {
    if (!t.isIdentifier(callee)) return false
    const meaning = this.names.resolveInOwner(callee.name).meaning
    return meaning?.kind === 'builtin' && meaning.name === name
  }

  // `name = value` of an owner name, recording what it holds and its kind.
  assign(name, value) {
    this.kinds.set(name, this.value(value))
    this.values.set(name, literalValue(value) ?? OTHER)
  }

  // A value that acts on nothing, by its kind: a literal, an owner name (its kind), `[…]` of such
  // (`array`), `{}`, a blob's `.buffer` (`buffer`), `new Uint16Array(<array>)` (`blob`), `new
  // DataView(<buffer>)` (`view`), an owner assignment of such. Neither built-in can throw there.
  value(node) {
    if (literalValue(node)) return 'literal'
    if (this.ownName(node)) return this.kinds.get(node.name) ?? 'literal'
    if (t.isArrayExpression(node)) {
      for (const e of node.elements) {
        if (!e || t.isSpreadElement(e)) refuse('an array with a hole or spread')
        this.value(e)
      }
      return 'array'
    }
    if (t.isObjectExpression(node) && !node.properties.length) return 'object'
    if (t.isNewExpression(node)) return this.construct(node)
    const buffer =
      t.isMemberExpression(node) &&
      !node.computed &&
      t.isIdentifier(node.property, { name: 'buffer' }) &&
      this.value(node.object) === 'blob'
    if (buffer) return 'buffer'
    if (
      t.isAssignmentExpression(node, { operator: '=' }) &&
      this.ownName(node.left)
    ) {
      this.assign(node.left.name, node.right)
      return this.kinds.get(node.left.name)
    }
    refuse(`a value that may act outside the owner: ${node.type}`)
  }

  construct(node) {
    const [argument, ...rest] = node.arguments
    const kind = argument && !rest.length ? this.value(argument) : null
    if (this.builtin(node.callee, 'Uint16Array') && kind === 'array')
      return 'blob'
    if (this.builtin(node.callee, 'DataView') && kind === 'buffer')
      return 'view'
    refuse('a new that is not a blob of an array or a view of its buffer')
  }

  // `(tmp = []).push(<values>)`, the fill or a word array.
  push(node) {
    const callee = node.callee
    const fills =
      t.isCallExpression(node) &&
      t.isMemberExpression(callee) &&
      !callee.computed &&
      t.isIdentifier(callee.property, { name: 'push' }) &&
      t.isAssignmentExpression(callee.object, { operator: '=' }) &&
      this.ownName(callee.object.left) &&
      t.isArrayExpression(callee.object.right) &&
      !callee.object.right.elements.length
    if (!fills) return false
    for (const argument of node.arguments) this.value(argument)
    this.kinds.set(callee.object.left.name, 'array')
    this.values.set(callee.object.left.name, OTHER)
    return true
  }

  item(node) {
    if (this.push(node)) return
    if (
      !t.isAssignmentExpression(node, { operator: '=' }) ||
      !this.ownName(node.left)
    )
      refuse(`a statement that may act outside the owner: ${node.type}`)
    this.assign(node.left.name, node.right)
  }

  // `R = <call>(<interpreter>, this, K)` (or `var R = …`): the root starts at K with the owner's
  // `this`.
  startCall(statement) {
    const [left, right] = startParts(statement)
    const call =
      this.ownName(left) &&
      t.isCallExpression(right) &&
      t.isIdentifier(right.callee) &&
      this.names.resolveInOwner(right.callee.name).meaning?.kind === 'call'
    if (!call) return null
    const [fn, receiver, pc, ...rest] = right.arguments
    const ok =
      !rest.length &&
      t.isIdentifier(fn, { name: this.island.interpreter.id?.name }) &&
      t.isThisExpression(receiver) &&
      t.isNumericLiteral(pc)
    if (!ok) refuse('a call that is not the interpreter started with this')
    return { pc: pc.value, result: left.name }
  }

  // `if (<exception flag>) throw <exception flag> = 0, R;`
  rethrow(statement) {
    const flag = this.frame.exceptionFlag
    const thrown = t.isBlockStatement(statement?.consequent)
      ? statement.consequent.body
      : [statement?.consequent]
    const [only, ...rest] = thrown
    const argument = t.isThrowStatement(only) ? only.argument : null
    const values = t.isSequenceExpression(argument)
      ? argument.expressions
      : [argument]
    const clears = values
      .slice(0, -1)
      .every(
        (e) =>
          t.isAssignmentExpression(e, { operator: '=' }) &&
          t.isIdentifier(e.left, { name: flag }) &&
          literalValue(e.right),
      )
    const ok =
      t.isIfStatement(statement) &&
      !statement.alternate &&
      t.isIdentifier(statement.test, { name: flag }) &&
      !rest.length &&
      clears &&
      t.isIdentifier(values.at(-1), { name: this.start.result })
    if (!ok) refuse('no rethrow of the interpreter result after the start')
  }

  // After the start only literal writes of owner names: nothing reads them again.
  after(statement) {
    const ok =
      t.isExpressionStatement(statement) &&
      itemsOf(statement).every(
        (e) =>
          t.isAssignmentExpression(e, { operator: '=' }) &&
          this.ownName(e.left) &&
          literalValue(e.right),
      )
    if (!ok) refuse(`a statement after the start: ${statement.type}`)
  }

  statement(s) {
    if (t.isFunctionDeclaration(s)) {
      if (s !== this.island.interpreter)
        refuse('a function beside the interpreter')
      return
    }
    const start = this.startCall(s)
    if (start) {
      this.start = start
      return
    }
    if (t.isVariableDeclaration(s, { kind: 'var' })) {
      for (const d of s.declarations) {
        if (!t.isIdentifier(d.id)) refuse('a pattern declarator')
        if (d.init) this.assign(d.id.name, d.init)
      }
      return
    }
    if (!t.isExpressionStatement(s)) refuse(`a ${s.type} before the start`)
    for (const e of itemsOf(s)) this.item(e)
  }

  read() {
    const body = this.island.owner.body.body
    let k = 0
    for (; k < body.length && !this.start; k++) this.statement(body[k])
    if (!this.start) refuse('no start call')
    this.rethrow(body[k])
    for (const s of body.slice(k + 1)) this.after(s)
    // The reset names the root starts with: what they hold at the start call.
    const resets = new Map()
    for (const name of this.frame.reset) {
      const value = this.values.get(name)
      if (value === OTHER)
        refuse(`reset name ${name} holds no literal at the start`)
      if (value) resets.set(name, value.v)
    }
    return { start: this.start.pc, resets }
  }
}

// The IIFE call of the owner, found in the function around it.
function ownerCall(island) {
  const { owner, functions } = island
  const around = functions[functions.indexOf(owner) - 1]
  let call = null
  if (around)
    t.traverseFast(around, (node) => {
      if (t.isCallExpression(node) && node.callee === owner) call = node
    })
  const ok =
    call &&
    !call.arguments.length &&
    !owner.params.length &&
    !owner.async &&
    !owner.generator &&
    t.isFunctionExpression(owner)
  if (!ok) refuse('the owner is not a function expression called with nothing')
  return call
}

/**
 * The owner of an island, read whole: `{ call, start, resets }`, `call` the owner's IIFE call
 * (its value `undefined`, as the owner returns nothing), `start` the root's entry PC, `resets` the
 * literal each reset name holds at the start; or `{ refusal: 'island-owner', detail }`. `names`
 * is the island's `IslandNames`, `frame` its `readFrame`.
 */
export function readOwner(island, names, frame) {
  try {
    const call = ownerCall(island)
    return { call, ...new OwnerReader(island, names, frame).read() }
  } catch (error) {
    if (!(error instanceof OwnerRefusal)) throw error
    return { refusal: 'island-owner', detail: error.message }
  }
}
