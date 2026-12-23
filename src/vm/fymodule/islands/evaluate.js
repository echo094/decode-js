import * as t from '@babel/types'
import { evaluateCall, evaluateConstruct } from './calls.js'
import {
  binary,
  choice,
  constant,
  refuse,
  result,
  sameValue,
  unary,
} from './values.js'
import { MODEL_BINARY } from '../syntax/operators.js'

// One instruction's handler, specialized for its flag word, run symbolically: its operands are
// constants, the interpreter's locals hold symbolic values, the owner's names are the machine's
// storage by role, and the helpers do what the prelude proved. The result is the ordered list of
// effects the handler has; a construct outside this vocabulary refuses the island.

class Evaluator {
  constructor(context, operands) {
    this.context = context
    this.frames = [{ declared: null, values: new Map() }]
    this.effects = []
    this.registers = new Map()
    this.ids = 0
    for (const [k, name] of context.dispatch.operands.entries())
      this.frames[0].values.set(name, constant(operands[k]))
    // A reset name's value so far, as a local's: `own` is its value on entry, and a run-time
    // branch copies and merges it with the locals.
    for (const [name, role] of context.roles)
      if (role === 'reset')
        this.frames[0].values.set(name, Object.freeze({ k: 'own', name, role }))
  }

  roleOf(name) {
    return this.context.roles.get(name) ?? 'storage'
  }

  next(what) {
    return result(this.ids++, what)
  }

  frameOf(name) {
    for (let k = this.frames.length - 1; k > 0; k--)
      if (this.frames[k].declared.has(name)) return this.frames[k]
    return this.context.names.resolve(name).kind === 'local'
      ? this.frames[0]
      : null
  }

  lookup(name) {
    const frame = this.frameOf(name)
    if (frame) {
      if (frame.values.has(name)) return frame.values.get(name)
      if (this.context.dispatch.flags.has(name))
        refuse('a flag read as a value')
      refuse(`a local read before it is set: ${name}`)
    }
    const meaning = this.context.names.resolve(name)
    if (meaning.kind === 'own') {
      const role = this.roleOf(name)
      return role === 'reset'
        ? this.frames[0].values.get(name)
        : Object.freeze({ k: 'own', name, role })
    }
    if (meaning.kind === 'helper') {
      if (meaning.meaning.kind === 'global-object')
        return Object.freeze({ k: 'global', name })
      return Object.freeze({ k: 'helper', meaning: meaning.meaning, name })
    }
    if (name === 'undefined') return constant(undefined)
    return Object.freeze({ k: 'host', name })
  }

  assign(name, value) {
    const frame = this.frameOf(name)
    if (frame) return void frame.values.set(name, value)
    const meaning = this.context.names.resolve(name)
    if (meaning.kind !== 'own')
      return void this.effects.push({ op: 'host-write', name, value })
    const role = this.roleOf(name)
    if (role === 'reset') this.frames[0].values.set(name, value)
    if (role === 'pc') this.effects.push({ op: 'pc', value })
    else this.effects.push({ op: 'own-write', name, role, value })
  }

  block(statements) {
    for (const s of statements) {
      this.statement(s)
      if (this.ended()) return
    }
  }

  ended() {
    const last = this.effects.at(-1)
    return last?.op === 'throw' || last?.op === 'unbound'
  }

  statement(s) {
    if (t.isExpressionStatement(s)) return void this.expression(s.expression)
    if (t.isBlockStatement(s)) return this.block(s.body)
    if (t.isEmptyStatement(s)) return
    if (t.isVariableDeclaration(s)) return this.declaration(s)
    if (t.isIfStatement(s)) {
      const test = this.expression(s.test)
      if (test.k === 'const')
        return test.v
          ? this.statement(s.consequent)
          : s.alternate && this.statement(s.alternate)
      return this.branch(
        test,
        () => this.statement(s.consequent),
        () => s.alternate && this.statement(s.alternate),
      )
    }
    if (t.isTryStatement(s) && !s.handler) return this.tryFinally(s)
    if (t.isThrowStatement(s))
      return void this.effects.push({
        op: 'throw',
        value: this.expression(s.argument),
      })
    refuse(`a ${s.type} in a handler`)
  }

  declaration(s) {
    for (const d of s.declarations) {
      if (!t.isIdentifier(d.id)) refuse('a pattern in a handler')
      if (d.init) this.assign(d.id.name, this.expression(d.init))
    }
  }

  tryFinally(s) {
    const start = this.effects.length
    this.block(s.block.body)
    const body = this.effects.splice(start)
    this.block(s.finalizer.body)
    const fin = this.effects.splice(start)
    this.effects.push({ op: 'try-finally', body, finally: fin })
  }

  // A test known only at run time: both arms run on copies of the locals, then merge.
  branch(test, yes, no) {
    const copy = () =>
      this.frames.map((f) => ({ ...f, values: new Map(f.values) }))
    const before = copy()
    const start = this.effects.length
    yes()
    const thenEffects = this.effects.splice(start)
    const thenFrames = this.frames
    this.frames = before
    no()
    const elseEffects = this.effects.splice(start)
    this.frames = thenFrames.map((frame, k) => ({
      ...frame,
      values: mergeValues(test, frame.values, this.frames[k].values),
    }))
    if (thenEffects.length || elseEffects.length)
      this.effects.push({
        op: 'if',
        test,
        then: thenEffects,
        else: elseEffects,
      })
  }

  // A conditional or logical expression whose test is known only at run time.
  choose(node) {
    const conditional = t.isConditionalExpression(node)
    const test = this.expression(conditional ? node.test : node.left)
    if (test.k === 'const') {
      if (conditional)
        return this.expression(test.v ? node.consequent : node.alternate)
      if (node.operator === '&&')
        return test.v ? this.expression(node.right) : test
      if (node.operator === '||')
        return test.v ? test : this.expression(node.right)
      refuse('a ?? in a handler')
    }
    let a
    let b
    this.branch(
      test,
      () => {
        if (conditional) a = this.expression(node.consequent)
        else a = node.operator === '&&' ? this.expression(node.right) : test
      },
      () => {
        if (conditional) b = this.expression(node.alternate)
        else b = node.operator === '&&' ? test : this.expression(node.right)
      },
    )
    return choice(test, a, b)
  }

  // A literal, a name or `this`, or null for any other expression.
  leaf(n) {
    if (t.isNumericLiteral(n) || t.isStringLiteral(n) || t.isBooleanLiteral(n))
      return constant(n.value)
    if (t.isNullLiteral(n)) return constant(null)
    if (t.isIdentifier(n)) return this.lookup(n.name)
    if (t.isThisExpression(n)) return Object.freeze({ k: 'this' })
    return null
  }

  expression(n) {
    const leaf = this.leaf(n)
    if (leaf) return leaf
    if (t.isUnaryExpression(n)) return this.unaryExpression(n)
    if (t.isBinaryExpression(n)) {
      if (!MODEL_BINARY.has(n.operator)) refuse(`the operator ${n.operator}`)
      return binary(
        n.operator,
        this.expression(n.left),
        this.expression(n.right),
      )
    }
    if (t.isSequenceExpression(n))
      return n.expressions.reduce(
        (_, x) => this.expression(x),
        constant(undefined),
      )
    if (t.isAssignmentExpression(n)) return this.assignment(n)
    if (t.isUpdateExpression(n)) return this.update(n)
    if (t.isConditionalExpression(n) || t.isLogicalExpression(n))
      return this.choose(n)
    if (t.isMemberExpression(n)) return this.member(n)
    if (t.isArrayExpression(n)) return this.array(n)
    if (t.isObjectExpression(n)) {
      if (n.properties.length) refuse('an object literal with properties')
      return Object.freeze({ k: 'object', id: this.ids++ })
    }
    if (t.isFunctionExpression(n)) return Object.freeze({ k: 'fn', node: n })
    if (t.isCallExpression(n)) return evaluateCall(this, n)
    if (t.isNewExpression(n)) return evaluateConstruct(this, n)
    refuse(`a ${n.type} in a handler`)
  }

  unaryExpression(n) {
    if (n.operator === 'void') {
      this.expression(n.argument)
      return constant(undefined)
    }
    if (n.operator === 'delete') {
      if (!t.isMemberExpression(n.argument)) refuse('a delete of a name')
      const { object, key } = this.place(n.argument)
      const value = this.next('delete')
      this.effects.push({ op: 'delete', object, key, result: value })
      return value
    }
    if (n.operator === 'typeof')
      return unary('typeof', this.expression(n.argument))
    return unary(n.operator, this.expression(n.argument))
  }

  array(n) {
    if (n.elements.some((e) => !e || t.isSpreadElement(e)))
      refuse('a sparse or spread array')
    const items = n.elements.map((e) => this.expression(e))
    return Object.freeze({ k: 'array', items, id: this.ids++ })
  }

  place(member) {
    const object = this.expression(member.object)
    const key = member.computed
      ? this.expression(member.property)
      : constant(member.property.name)
    return { object, key }
  }

  member(n) {
    const { object, key } = this.place(n)
    if (object.k === 'own' && object.role === 'registers') {
      if (key.k !== 'const') refuse('a register read by a run-time index')
      return this.registers.get(key.v) ?? Object.freeze({ k: 'reg', i: key.v })
    }
    if (object.k === 'own' && key.k === 'const' && key.v === 'length')
      return Object.freeze({ k: 'len', of: object.name })
    if (object.k === 'own' && key.k === 'const' && key.v === 'buffer')
      if (this.context.blobs.has(object.name))
        return Object.freeze({ k: 'buffer', of: object.name })
    const value = this.next('read')
    this.effects.push({ op: 'read', object, key, result: value })
    return value
  }

  assignment(n) {
    let value
    if (n.operator === '=') value = this.expression(n.right)
    else {
      const o = n.operator.slice(0, -1)
      if (!MODEL_BINARY.has(o)) refuse(`the operator ${n.operator}`)
      value = binary(o, this.expression(n.left), this.expression(n.right))
    }
    if (t.isIdentifier(n.left)) {
      this.assign(n.left.name, value)
      return value
    }
    if (!t.isMemberExpression(n.left)) refuse('an assignment to a pattern')
    const { object, key } = this.place(n.left)
    if (object.k === 'own' && object.role === 'registers') {
      if (key.k !== 'const') refuse('a register write by a run-time index')
      this.registers.set(key.v, value)
      this.effects.push({ op: 'register', index: key.v, value })
    } else this.effects.push({ op: 'write', object, key, value })
    return value
  }

  update(n) {
    const before = this.expression(n.argument)
    const step = t.assignmentExpression(
      n.operator === '++' ? '+=' : '-=',
      n.argument,
      t.numericLiteral(1),
    )
    this.assignment(step)
    return n.prefix ? this.expression(n.argument) : unary('+', before)
  }
}

// The locals after a run-time branch: a name the arms leave different holds a choice.
function mergeValues(test, thenValues, elseValues) {
  const out = new Map()
  for (const name of new Set([...thenValues.keys(), ...elseValues.keys()])) {
    const a = thenValues.get(name)
    const b = elseValues.get(name)
    out.set(name, sameValue(a, b) ? a : choice(test, a, b))
  }
  return out
}

/**
 * The effects of one instruction: `handler` is its specialized dispatch block, `operands` its
 * three operand values; `context` is `{ dispatch, names, roles, blobs, interpreterName }`. Throws
 * `HandlerRefusal` (`values.js`) for a construct the evaluator does not read.
 */
export function evaluateHandler(context, handler, operands) {
  const evaluator = new Evaluator(context, operands)
  evaluator.block(handler.body)
  return evaluator.effects
}

/**
 * The effects of `statements` run with one more frame of locals (`locals`, a Map from name to
 * value), for code that is no handler: the interpreter's catch clause. `context` as for
 * `evaluateHandler`; no operand is bound. Throws `HandlerRefusal`.
 */
export function evaluateWithLocals(context, statements, locals) {
  const evaluator = new Evaluator(context, [])
  evaluator.frames.push({
    declared: new Set(locals.keys()),
    values: new Map(locals),
  })
  evaluator.block(statements)
  return evaluator.effects
}
