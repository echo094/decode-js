import * as t from '@babel/types'

// A frame's expressions as operations. A subexpression naming no register (no slot member, no
// frame's function) is host code: one `expression` value, written as given; a literal is a
// `literal`. Everything else is lowered in the source's evaluation order:
//
// - A register operand is read when its operation runs, after every operand evaluated later, so
//   it is copied into a temporary first where a later operand may write it: one assigning or
//   updating that slot, or, for a register some frame captures, one that may run code.
// - `c ? x : y`, `a && b`, `a || b` are written in the compiler shape value planning rebuilds: the
//   arms writing one register, a branch past the right side keeping the left value.
// - `x++` writes `-(-old)` (ToNumeric) and stores it plus one: exact but for a BigInt.
// - A host variable is written by `host-write`, a global by `global-write`, an enclosing frame's
//   slot by `upvalue-write`.
//
// Temporaries are a stack above the frame's slots: an expression frees what it allocated once its
// value is in its destination.

import { NOT_LITERAL, literalValue, memberKey, unsupported } from './forms.js'
import { assignSlot, assignment, update } from './writes.js'
import { MODEL_BINARY, MODEL_UNARY } from '../syntax/operators.js'

// Each compound form naming a register, by node type: its lowering into a destination.
const FORMS = {
  SequenceExpression: (lowering, node, to) => lowering.sequence(node, to),
  AssignmentExpression: (lowering, node, to) => assignment(lowering, node, to),
  UpdateExpression: (lowering, node, to) => update(lowering, node, to),
  MemberExpression: (lowering, node, to) => lowering.member(node, to),
  CallExpression: (lowering, node, to) => lowering.call(node, to),
  NewExpression: (lowering, node, to) => lowering.call(node, to),
  BinaryExpression: (lowering, node, to) => lowering.binary(node, to),
  UnaryExpression: (lowering, node, to) => lowering.unary(node, to),
  ConditionalExpression: (lowering, node, to) => lowering.conditional(node, to),
  LogicalExpression: (lowering, node, to) => lowering.logical(node, to),
  ArrayExpression: (lowering, node, to) => lowering.array(node, to),
  ObjectExpression: (lowering, node, to) => lowering.object(node, to),
}

// What an assignment or an update writes, or null for any other node.
function targetOf(node) {
  if (t.isAssignmentExpression(node)) return node.left
  return t.isUpdateExpression(node) ? node.argument : null
}

/** The expression lowering of one frame; `program` is the stage's shared state. */
export class ExpressionLowering {
  constructor(program, frame) {
    this.program = program
    this.frame = frame
    this.cases = program.cases
    this.base = frame.registerCount
    this.depth = 0
    this.maxRegister = frame.registerCount
    // The registers of this frame some other frame captures.
    this.captured = program.capturedRegisters.get(frame.id)
  }

  // ---- registers --------------------------------------------------------------------------

  temporary() {
    const register = this.base + this.depth++
    this.maxRegister = Math.max(this.maxRegister, register + 1)
    return register
  }

  mark() {
    return this.depth
  }

  release(mark) {
    this.depth = mark
  }

  isTemporary(register) {
    return register >= this.base
  }

  // The slot a member names: `{ own: register }` or `{ capture: index }`, or null.
  slot(node) {
    const found = this.program.members.get(node)
    if (!found) return null
    if (found.frame === this.frame.id) return { own: found.register }
    const index = this.frame.captures.findIndex(
      (capture) =>
        capture.frame === found.frame && capture.register === found.register,
    )
    if (index < 0)
      throw new Error('A slot of an enclosing frame is not captured')
    return { capture: index }
  }

  // ---- what an expression names -----------------------------------------------------------

  namesRegister(node) {
    return this.program.namesRegister(node)
  }

  // Whether evaluating `node` may write register `register` of this frame.
  mayWrite(node, register) {
    if (this.captured.has(register) && this.mayRunCode(node)) return true
    let writes = false
    t.traverseFast(node, (child) => {
      const found = this.program.members.get(targetOf(child))
      if (found && found.frame === this.frame.id && found.register === register)
        writes = true
    })
    return writes
  }

  // Whether evaluating `node` may run code of the program (a call, a getter, a conversion).
  mayRunCode(node) {
    if (t.isLiteral(node) && !t.isTemplateLiteral(node)) return false
    if (t.isThisExpression(node) || t.isFunction(node)) return false
    if (t.isIdentifier(node)) return this.program.isGlobal(node)
    if (this.program.members.has(node)) return false
    if (
      t.isUnaryExpression(node, { operator: 'typeof' }) &&
      t.isIdentifier(node.argument)
    )
      return false
    if (
      t.isUnaryExpression(node) &&
      ['!', 'void', 'typeof'].includes(node.operator)
    )
      return this.mayRunCode(node.argument)
    if (t.isSequenceExpression(node))
      return node.expressions.some((item) => this.mayRunCode(item))
    if (t.isConditionalExpression(node) || t.isLogicalExpression(node))
      return [node.test, node.left, node.right, node.consequent, node.alternate]
        .filter(Boolean)
        .some((item) => this.mayRunCode(item))
    if (t.isArrayExpression(node))
      return node.elements.some((item) => !item || this.mayRunCode(item))
    if (
      t.isAssignmentExpression(node, { operator: '=' }) &&
      (this.program.members.has(node.left) ||
        (t.isIdentifier(node.left) && !this.program.isGlobal(node.left)))
    )
      return this.mayRunCode(node.right)
    return true
  }

  // ---- emitting ---------------------------------------------------------------------------

  emit(operation) {
    return this.cases.emit(operation)
  }

  assign(destination, value) {
    this.emit({ kind: 'assign', destination, value })
    return destination
  }

  // `destination`, or a fresh temporary when it is undefined.
  target(destination) {
    return destination ?? this.temporary()
  }

  // ---- values -----------------------------------------------------------------------------

  /** The register holding `node`'s value: a slot register of this frame, or a temporary. */
  value(node) {
    if (t.isParenthesizedExpression(node)) return this.value(node.expression)
    const own = this.slot(node)?.own
    if (own !== undefined) return own
    // An assignment to a slot of this frame: the slot holds its value.
    if (t.isAssignmentExpression(node)) {
      const target = this.slot(node.left)?.own
      if (target !== undefined) {
        this.assignSlot(node, target)
        return target
      }
    }
    return this.into(node)
  }

  /** Evaluates `node` for its effects; its value is discarded. */
  effect(node) {
    const mark = this.mark()
    this.value(node)
    this.release(mark)
  }

  // The registers of `nodes`, evaluated in order, a register operand copied where a later one may
  // write it.
  // `after` are nodes evaluated after these whose operation still reads them (a call's arguments,
  // for its receiver).
  operands(nodes, after = []) {
    const registers = []
    nodes.forEach((node, index) => {
      let register = this.value(node)
      if (
        !this.isTemporary(register) &&
        [...nodes.slice(index + 1), ...after].some((later) =>
          this.mayWrite(later, register),
        )
      )
        register = this.assign(this.temporary(), {
          kind: 'register',
          index: register,
        })
      registers.push(register)
    })
    return registers
  }

  /**
   * Writes `node`'s value into `destination` (a fresh temporary when undefined) and returns it;
   * the temporaries it used above the destination are freed.
   */
  into(node, destination) {
    const result = this.target(destination)
    const mark = this.mark()
    this.lower(node, result)
    this.release(mark)
    return result
  }

  lower(node, destination) {
    if (t.isParenthesizedExpression(node))
      return this.lower(node.expression, destination)
    const literal = literalValue(node)
    if (literal !== NOT_LITERAL)
      return this.assign(
        destination,
        literal === undefined
          ? { kind: 'undefined' }
          : { kind: 'literal', value: literal },
      )
    const slot = this.slot(node)
    if (slot?.own !== undefined)
      return this.assign(destination, { kind: 'register', index: slot.own })
    if (slot)
      return this.emit({
        kind: 'upvalue-read',
        destination,
        index: slot.capture,
      })
    if (t.isFunction(node) && this.program.isFrame(node))
      return this.closure(node, destination)
    if (!this.namesRegister(node)) {
      if (t.isThisExpression(node))
        return this.assign(destination, { kind: 'this' })
      return this.assign(destination, {
        kind: 'expression',
        node: t.cloneNode(node, true),
      })
    }
    const form = FORMS[node.type]
    return form ? form(this, node, destination) : unsupported(node)
  }

  sequence(node, destination) {
    node.expressions.slice(0, -1).forEach((item) => this.effect(item))
    return this.lower(node.expressions.at(-1), destination)
  }

  member(node, destination) {
    const [object, key] = this.operands([node.object, memberKey(node)])
    return this.emit({ kind: 'property-read', destination, object, key })
  }

  binary(node, destination) {
    if (!MODEL_BINARY.has(node.operator)) unsupported(node)
    const [left, right] = this.operands([node.left, node.right])
    return this.assign(destination, {
      kind: 'binary',
      operator: node.operator,
      left,
      right,
    })
  }

  array(node, destination) {
    if (node.elements.some((item) => !item || t.isSpreadElement(item)))
      unsupported(node)
    const elements = this.operands(node.elements)
    return this.emit({ kind: 'array', destination, elements })
  }

  unary(node, destination) {
    if (node.operator === 'void') {
      this.effect(node.argument)
      return this.assign(destination, { kind: 'undefined' })
    }
    if (node.operator === 'typeof') {
      const source = this.value(node.argument)
      return this.assign(destination, { kind: 'typeof', source })
    }
    if (node.operator === 'delete') {
      if (!t.isMemberExpression(node.argument)) unsupported(node)
      const [object, key] = this.operands([
        node.argument.object,
        memberKey(node.argument),
      ])
      return this.emit({ kind: 'property-delete', destination, object, key })
    }
    if (!MODEL_UNARY.has(node.operator)) unsupported(node)
    const source = this.value(node.argument)
    return this.assign(destination, {
      kind: 'unary',
      operator: node.operator,
      source,
    })
  }

  conditional(node, destination) {
    const otherwise = this.cases.label()
    const merge = this.cases.label()
    const mark = this.mark()
    const test = this.value(node.test)
    this.cases.branch(test, 'false', otherwise)
    this.release(mark)
    this.into(node.consequent, destination)
    this.cases.jump(merge)
    this.cases.place(otherwise)
    this.into(node.alternate, destination)
    this.cases.place(merge)
    return destination
  }

  logical(node, destination) {
    if (node.operator === '??') unsupported(node)
    const merge = this.cases.label()
    this.into(node.left, destination)
    this.cases.branch(
      destination,
      node.operator === '&&' ? 'false' : 'true',
      merge,
    )
    this.into(node.right, destination)
    this.cases.place(merge)
    return destination
  }

  object(node, destination) {
    const pairs = []
    for (const property of node.properties) {
      if (
        !t.isObjectProperty(property) ||
        property.computed ||
        !(
          t.isIdentifier(property.key) ||
          t.isStringLiteral(property.key) ||
          t.isNumericLiteral(property.key)
        )
      )
        unsupported(node)
      pairs.push(property)
    }
    // Each key a literal, each value in order.
    const registers = []
    for (const property of pairs) {
      const key = this.assign(this.temporary(), {
        kind: 'literal',
        value: t.isIdentifier(property.key)
          ? property.key.name
          : String(property.key.value),
      })
      registers.push(key)
    }
    const values = this.operands(pairs.map((property) => property.value))
    return this.emit({
      kind: 'object',
      destination,
      pairs: registers.map((key, index) => ({ key, value: values[index] })),
    })
  }

  call(node, destination) {
    if (node.arguments.some((item) => t.isSpreadElement(item)))
      unsupported(node)
    const construct = t.isNewExpression(node)
    const { callee } = node
    if (construct || !t.isMemberExpression(callee)) {
      const [calleeRegister, ...args] = this.operands([
        callee,
        ...node.arguments,
      ])
      return this.emit({
        kind: 'call',
        mode: construct ? 'construct' : 'apply',
        destination,
        callee: calleeRegister,
        receiver: { kind: 'none' },
        arguments: { kind: 'fixed', registers: args },
      })
    }
    // A method call: the object and key, the method read from them, then the arguments; the
    // object is the receiver, read again when the call runs.
    const [object, key] = this.operands(
      [callee.object, memberKey(callee)],
      node.arguments,
    )
    const method = this.temporary()
    this.emit({ kind: 'property-read', destination: method, object, key })
    const args = this.operands(node.arguments)
    return this.emit({
      kind: 'call',
      mode: 'apply',
      destination,
      callee: method,
      receiver: { kind: 'register', index: object },
      arguments: { kind: 'fixed', registers: args },
    })
  }

  // `v[k] = e` or `v[k] op= e` for a slot of this frame, written into its register.
  assignSlot(node, register) {
    return assignSlot(this, node, register)
  }

  closure(node, destination) {
    const child = this.program.frameOf(node)
    const captures = child.captures.map((capture) => {
      if (capture.frame === this.frame.id)
        return { kind: 'local', index: capture.register }
      const index = this.frame.captures.findIndex(
        (own) =>
          own.frame === capture.frame && own.register === capture.register,
      )
      if (index < 0) throw new Error("A child's capture is not this frame's")
      return { kind: 'upvalue', index }
    })
    return this.cases.emitTo(
      this.program.entryLabel(child),
      { kind: 'closure', destination, entry: null, captures },
      'entry',
    )
  }
}
