import { decline } from '../refusal/refusal.js'
import { Label, Register } from './function-code.js'
import { closureOf } from './lower-values.js'

// Calls, and what a function does before its own code: creating closures and taking parameters.

// Every register an operation names.
function registersOf(value, found = new Set()) {
  if (value instanceof Register) found.add(value)
  else if (Array.isArray(value))
    value.forEach((each) => registersOf(each, found))
  else if (value && typeof value === 'object' && value.kind !== 'expression')
    Object.values(value).forEach((each) => registersOf(each, found))
  return found
}

function stackRegisters(items) {
  const found = new Set()
  for (const { operation } of items) registersOf(operation, found)
  return [...found].filter(({ slot }) => slot !== undefined)
}

// The encoded program computes the arguments before the callee. The source has the callee first, so
// its code moves in front of theirs, to registers theirs do not use.
function moveCalleeFirst(code, start, calleeStart) {
  const callee = code.items.splice(calleeStart)
  const slots = stackRegisters(code.items.slice(start)).map(({ slot }) => slot)
  const own = stackRegisters(callee)
  const first = Math.min(...own.map(({ slot }) => slot))
  const shift = Math.max(0, Math.max(-1, ...slots) + 1 - first)
  if (Number.isFinite(shift)) for (const register of own) register.slot += shift
  code.items.splice(start, 0, ...callee)
}

/** `f(...)` and `new F(...)`: the arguments, then the callee, are on the stack. */
export function lowerCall({ code }, { operation, operands: [count] }) {
  const callee = code.pop()
  const parts = Array.from({ length: count }, () => code.pop()).reverse()
  const start = parts[0]?.start ?? callee.start
  const read = callee.producer?.operation
  const method = operation.kind === 'call' && read?.kind === 'property-read'
  if (method) {
    // The method is read to a register of its own, so that its object is still there for the call.
    const { slot } = read.key
    callee.register = new Register({ slot: slot + 1 })
    read.destination = callee.register
  }
  if (count) moveCalleeFirst(code, start, callee.start)
  const registers = parts.map(({ register }) => register)
  code.push(
    {
      kind: 'call',
      mode: operation.kind === 'call' ? 'apply' : 'construct',
      callee: callee.register,
      receiver: method
        ? { kind: 'register', index: read.object }
        : { kind: 'none' },
      arguments: { kind: 'fixed', registers },
    },
    start,
  )
}

/** A call of a function of the encoder's, whose name is not in the code: its arguments are on the stack. */
export function lowerGlobalCall(lowering, { operation, operands }) {
  lowering.code.push({ kind: 'global-read', name: operation.name })
  lowerCall(lowering, { operation: { kind: 'call' }, operands })
}

/** Creates the functions named on the stack, but for those read where the source has them. */
export function lowerClosures(lowering) {
  const { code, scope } = lowering
  const names = []
  while (code.stack.length)
    names.unshift(code.popConstant('unresolved-name', 'A function has no name'))
  for (const name of names) {
    const key = scope.closures.get(name)
    if (!key) decline('unresolved-name', `${name} holds no function`)
    if (key === name) continue
    const destination = new Register({ name })
    code.emit({ ...closureOf(lowering, key), destination })
  }
}

// `b = 3` in a parameter list is compiled as that assignment, before the arguments are taken. The
// source assigns only when there is no argument.
function guardDefault(code, name, start, end) {
  const after = new Label()
  const [value, missing] = [0, 1].map((slot) => new Register({ slot }))
  const assignment = code.items.splice(start, end - start)
  code.copy(value, new Register({ name }))
  code.assign(missing, { kind: 'undefined' })
  const operands = { left: value, right: missing }
  code.assign(value, { kind: 'binary', operator: '===', ...operands })
  code.emit({ kind: 'branch', condition: value, when: 'false', target: after })
  code.items.push(...assignment)
  code.place(after)
}

/** Takes the parameters named on the stack; a name after an assignment to it has a default. */
export function lowerParameters(lowering) {
  const { code } = lowering
  const parameters = []
  const defaults = []
  const entries = code.stack.splice(0)
  const items = code.items.splice(entries[0]?.start ?? code.items.length)
  const offset = entries[0]?.start ?? 0
  entries.forEach((entry, index) => {
    if (!entry.constant) return
    entry.constant.item.dropped = true
    const name = entry.constant.value
    const before = entries[index - 1]
    if (before && !before.constant)
      defaults.push({ name, start: before.start, end: entry.start })
    parameters.push(name)
  })
  if (parameters.length + defaults.length !== entries.length)
    decline('unresolved-name', 'A parameter has no name')
  for (const { name, start, end } of defaults) {
    const from = code.items.length
    code.items.push(...items.slice(start - offset, end - offset))
    guardDefault(code, name, from, code.items.length)
  }
  lowering.parameters = parameters
  lowering.bodyStart = code.items.length
}
