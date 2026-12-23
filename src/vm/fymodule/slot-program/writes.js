import * as t from '@babel/types'
import { COMPOUND, memberKey, unsupported } from './forms.js'

// The slot program's writes: an assignment to a slot of the frame, to an enclosing frame's slot,
// to a host variable or a global, to a member; an update, `-(-old)` stored plus or minus one
// (exact but for a BigInt). Each takes the frame's expression lowering.

export function assignSlot(lowering, node, register) {
  const operator = compoundOperator(node)
  if (!operator) {
    if (!writesEarly(lowering, node.right))
      return lowering.into(node.right, register)
    const index = lowering.into(node.right)
    return lowering.assign(register, { kind: 'register', index })
  }
  const [left, right] = lowering.operands([node.left, node.right])
  return lowering.assign(register, { kind: 'binary', operator, left, right })
}

// Whether lowering `node` into a register writes the register before the last step of its value: a
// logical writes its left value first, an update or an assignment its value before it is stored
// (one to a slot of this frame, or `o[k] = X`, stores it first).
// A slot written so would show the unfinished value to the steps left, to a function they call and
// to a handler a throw enters.
function writesEarly(lowering, node) {
  if (t.isParenthesizedExpression(node))
    return writesEarly(lowering, node.expression)
  if (t.isSequenceExpression(node))
    return writesEarly(lowering, node.expressions.at(-1))
  if (t.isConditionalExpression(node))
    return [node.consequent, node.alternate].some((arm) =>
      writesEarly(lowering, arm),
    )
  if (!lowering.namesRegister(node)) return false
  if (t.isAssignmentExpression(node)) {
    const slot = lowering.slot(node.left)
    if (slot?.own !== undefined) return false
    const stored = !slot && t.isMemberExpression(node.left)
    return !stored || node.operator !== '='
  }
  return t.isLogicalExpression(node) || t.isUpdateExpression(node)
}

// The binary operator of a compound assignment, null for `=`.
function compoundOperator(node) {
  if (node.operator === '=') return null
  return COMPOUND.get(node.operator) ?? unsupported(node)
}

// The place `target` names, one of an enclosing frame's slot, a host variable, a global or a
// member: `{ read, write }`, or null for any other. `read()` emits its read and returns the
// register holding the value; `write(source)` emits the write of a register to it. A member's
// object and key are evaluated here, once; `after` are the nodes evaluated before the write, which
// may write the slots they came from.
function placeOf(lowering, target, after = []) {
  const slot = lowering.slot(target)
  if (slot) return capturedPlace(lowering, slot.capture)
  if (t.isIdentifier(target)) return namedPlace(lowering, target)
  if (t.isMemberExpression(target)) return memberPlace(lowering, target, after)
  return null
}

function capturedPlace(lowering, index) {
  return {
    read() {
      const destination = lowering.temporary()
      lowering.emit({ kind: 'upvalue-read', destination, index })
      return destination
    },
    write: (source) => lowering.emit({ kind: 'upvalue-write', index, source }),
  }
}

function namedPlace(lowering, identifier) {
  const { name } = identifier
  const global = lowering.program.isGlobal(identifier)
  const kind = global ? 'global-write' : 'host-write'
  return {
    read: () => lowering.into(identifier),
    write: (source) => lowering.emit({ kind, name, source }),
  }
}

function memberPlace(lowering, member, after) {
  const [object, key] = lowering.operands(
    [member.object, memberKey(member)],
    after,
  )
  return {
    read() {
      const destination = lowering.temporary()
      lowering.emit({ kind: 'property-read', destination, object, key })
      return destination
    },
    write: (value) =>
      lowering.emit({ kind: 'property-write', object, key, value }),
  }
}

export function assignment(lowering, node, destination) {
  const { left } = node
  const operator = compoundOperator(node)
  const slot = lowering.slot(left)
  if (slot?.own !== undefined) {
    assignSlot(lowering, node, slot.own)
    return lowering.assign(destination, { kind: 'register', index: slot.own })
  }
  if (!operator && !slot && t.isMemberExpression(left))
    return assignMember(lowering, node, destination)
  const place = placeOf(lowering, left, [node.right]) ?? unsupported(node)
  if (operator) {
    const old = place.read()
    const right = lowering.value(node.right)
    lowering.assign(destination, { kind: 'binary', operator, left: old, right })
  } else lowering.into(node.right, destination)
  place.write(destination)
  return destination
}

// `o[k] = X`: the three evaluated in order, X written from the register holding it.
function assignMember(lowering, { left, right }, destination) {
  const [object, key, value] = lowering.operands([
    left.object,
    memberKey(left),
    right,
  ])
  lowering.emit({ kind: 'property-write', object, key, value })
  return lowering.assign(destination, { kind: 'register', index: value })
}

// `x++`: the old value as a number, `-(-old)`, and that plus or minus one stored; the expression's
// value is the stored one for `++x`, the number for `x++`.
export function update(lowering, node, destination) {
  const { argument, prefix } = node
  const own = lowering.slot(argument)?.own
  if (own !== undefined) {
    step(lowering, node, { old: own, stored: own, destination })
    if (prefix) lowering.assign(destination, { kind: 'register', index: own })
    return destination
  }
  const place = placeOf(lowering, argument) ?? unsupported(node)
  const stored = step(lowering, node, { old: place.read(), destination })
  place.write(stored)
  return destination
}

// Steps the value in register `old` into `stored` (by default the destination of `++x`, a fresh
// temporary for `x++`), leaving the old number of `x++` in `destination`. Returns `stored`.
function step(lowering, { operator, prefix }, { old, stored, destination }) {
  const negate = (source, to) =>
    lowering.assign(to, { kind: 'unary', operator: '-', source })
  const number = negate(
    negate(old, lowering.temporary()),
    prefix ? lowering.temporary() : destination,
  )
  const one = lowering.assign(lowering.temporary(), {
    kind: 'literal',
    value: 1,
  })
  return lowering.assign(
    stored ?? (prefix ? destination : lowering.temporary()),
    {
      kind: 'binary',
      operator: operator === '++' ? '+' : '-',
      left: number,
      right: one,
    },
  )
}
