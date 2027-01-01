import * as t from '@babel/types'

// Evaluates a handler symbolically: what it does to the stack, the scope and the position, as a list
// of effects over the values it pops and the operands it reads. Values and effects are nested
// arrays headed by their kind, so two handlers that do the same thing give the same list however
// their statements and temporaries are written. Nothing of the input runs.
//
//   values   ['pop', n]  ['operand', n]  ['pool', v]  ['scope']  ['self']  ['register', name]
//            ['literal', v]  ['undefined']  ['global', name]  ['get', o, k]  ['attempt', v, v]
//            ['binary', op, l, r]  ['unary', op, v]  ['delete', o, k]  ['new', f, ...v]
//            ['object']  ['array']  ['varies']
//   effects  ['push', v]  ['receiver', v]  ['jump', v]  ['set', o, k, v]  ['chain-set', o, k, v]
//            ['append', o, v]  ['throw', v]  ['debugger']  ['return']  ['if', v, [...], [...]]

const STATE = ['code', 'position', 'scope', 'self', 'stack', 'pool']

class NotStraight extends Error {}
const giveUp = (node) => {
  throw new NotStraight(node?.type ?? 'missing node')
}

const EXPRESSIONS = Object.freeze({
  StringLiteral: (run, node) => ['literal', node.value],
  NumericLiteral: (run, node) => ['literal', node.value],
  Identifier: (run, node) => run.name(node.name),
  BinaryExpression: (run, node) => {
    const left = run.value(node.left)
    return ['binary', node.operator, left, run.value(node.right)]
  },
  UnaryExpression: (run, node) => {
    if (node.operator !== 'delete')
      return ['unary', node.operator, run.value(node.argument)]
    const [, object, key] = run.value(node.argument)
    return ['delete', object, key]
  },
  MemberExpression: (run, node) => run.member(node),
  CallExpression: (run, node) => {
    if (run.isStackCall(node, 'pop') && node.arguments.length === 0)
      return ['pop', run.pops++]
    return giveUp(node)
  },
  NewExpression: (run, node) => [
    'new',
    run.value(node.callee),
    ...node.arguments.map((argument) => run.value(argument)),
  ],
  ObjectExpression: (run, node) =>
    node.properties.length === 0 ? ['object'] : giveUp(node),
  ArrayExpression: (run, node) =>
    node.elements.length === 0 ? ['array'] : giveUp(node),
})

const opposite = (value) =>
  value[0] === 'unary' && value[1] === '!' ? value[2] : ['unary', '!', value]

const STATEMENTS = Object.freeze({
  EmptyStatement: () => {},
  DebuggerStatement: (run) => run.effects.push(['debugger']),
  BlockStatement: (run, node) => run.statements(node.body),
  ThrowStatement: (run, node) =>
    run.effects.push(['throw', run.value(node.argument)]),
  ReturnStatement: (run, node) =>
    node.argument ? giveUp(node) : run.effects.push(['return']),
  IfStatement: (run, node) => {
    const test = run.value(node.test)
    const written = new Set()
    const arm = (statement) => run.arm(statement, written)
    const [first, second] = [arm(node.consequent), arm(node.alternate)]
    // With something to do on the other side only, it is the opposite test.
    const isTurned = first.length === 0 && second.length > 0
    run.effects.push(
      isTurned
        ? ['if', opposite(test), second, []]
        : ['if', test, first, second],
    )
    for (const name of written) run.locals.set(name, ['varies'])
  },
  TryStatement: (run, node) => run.attempt(node),
  ExpressionStatement: (run, node) => run.effect(node.expression),
  VariableDeclaration: (run, node) => {
    for (const { id, init } of node.declarations)
      if (t.isIdentifier(id) && init) run.locals.set(id.name, run.value(init))
      else giveUp(node)
  },
})

class HandlerRun {
  constructor(roles) {
    this.roles = roles
    this.locals = new Map()
    this.effects = []
    this.pops = 0
    this.operands = 0
  }

  statements(nodes) {
    for (const node of nodes) (STATEMENTS[node.type] ?? giveUpAt)(this, node)
  }

  value(node) {
    return (EXPRESSIONS[node?.type] ?? giveUpAt)(this, node)
  }

  // A name no handler statement has written yet: a role, a register other handlers wrote, or a
  // global.
  name(name) {
    if (this.locals.has(name)) return this.locals.get(name)
    if (name === 'undefined') return ['undefined']
    for (const role of ['scope', 'self'])
      if (name === this.roles[role]) return [role]
    if (this.roles.registers.has(name)) return ['register', name]
    return ['global', name]
  }

  isRole(node, role) {
    return t.isIdentifier(node, { name: this.roles[role] })
  }

  isStackCall(node, method) {
    return (
      t.isMemberExpression(node.callee, { computed: false }) &&
      this.isRole(node.callee.object, 'stack') &&
      t.isIdentifier(node.callee.property, { name: method })
    )
  }

  member(node) {
    if (this.isRole(node.object, 'code')) {
      const { property } = node
      const next =
        t.isUpdateExpression(property, { operator: '++', prefix: false }) &&
        this.isRole(property.argument, 'position')
      return next ? ['operand', this.operands++] : giveUp(node)
    }
    if (this.isRole(node.object, 'pool'))
      return ['pool', this.value(node.property)]
    const object = this.value(node.object)
    return ['get', object, this.key(node)]
  }

  key(node) {
    return node.computed
      ? this.value(node.property)
      : ['literal', node.property.name]
  }

  // One arm of an `if`: its effects, listed apart. A local it writes, added to `written`, depends on
  // the path after the `if`; no operation computes with such a value.
  arm(statement, written) {
    if (!statement) return []
    const { effects } = this
    const before = new Map(this.locals)
    this.effects = []
    this.statements([statement])
    const own = this.effects
    this.effects = effects
    for (const [name, value] of this.locals)
      if (before.get(name) !== value) written.add(name)
    this.locals = before
    return own
  }

  // `try { x = a } catch { x = b }`: x is `a`, or `b` when `a` throws.
  attempt({ block, handler, finalizer }) {
    const only = (body) => {
      const [statement] = body.body
      const write = body.body.length === 1 && statement.expression
      return t.isAssignmentExpression(write, { operator: '=' }) ? write : null
    }
    const first = only(block)
    const second = handler && only(handler.body)
    if (finalizer || !first || !second) giveUp(block)
    if (!t.isIdentifier(first.left, { name: second.left.name })) giveUp(block)
    const tried = this.value(first.right)
    this.locals.set(first.left.name, [
      'attempt',
      tried,
      this.value(second.right),
    ])
  }

  effect(node) {
    if (t.isAssignmentExpression(node)) return this.write(node)
    if (!t.isCallExpression(node)) return giveUp(node)
    const values = () => node.arguments.map((argument) => this.value(argument))
    if (this.isStackCall(node, 'push'))
      return this.effects.push(['push', ...values()])
    if (this.roles.helpers.includes(node.callee.name))
      return this.effects.push(['chain-set', ...values()])
    if (t.isIdentifier(node.callee.property, { name: 'push' }))
      return this.effects.push([
        'append',
        this.value(node.callee.object),
        ...values(),
      ])
    return giveUp(node)
  }

  write({ operator, left, right }) {
    if (this.isRole(left, 'position') && operator === '+=')
      return this.effects.push(['jump', this.value(right)])
    // Any other write to the interpreter's own state is more than one operation's work.
    if (STATE.some((role) => this.isRole(left, role))) return giveUp(left)
    if (t.isIdentifier(left) && operator === '=') {
      const value = this.value(right)
      if (this.isRole(left, 'receiver')) this.effects.push(['receiver', value])
      else this.locals.set(left.name, value)
      return undefined
    }
    if (!t.isMemberExpression(left)) return giveUp(left)
    const object = this.value(left.object)
    const key = this.key(left)
    const value = this.value(right)
    const written =
      operator === '='
        ? value
        : ['binary', operator.slice(0, -1), ['get', object, key], value]
    return this.effects.push(['set', object, key, written])
  }
}

const giveUpAt = (run, node) => giveUp(node)

/**
 * `{ effects, operands, pops }` of a handler: what it does, and how much it reads and pops.
 * Null for a handler with a loop, a nested function or another form the evaluation does not follow.
 */
export function evaluateHandler(statements, roles) {
  const run = new HandlerRun(roles)
  try {
    run.statements(statements)
  } catch (error) {
    if (error instanceof NotStraight) return null
    throw error
  }
  return { effects: run.effects, operands: run.operands, pops: run.pops }
}
