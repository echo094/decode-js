import { VM_SWITCH_SCHEMA } from '../../switch/model/model.js'
import { Label, Register } from './function-code.js'
import { lowerFunction } from './lower-function.js'
import { newUpdates, onlyUpdates } from './record-updates.js'

// Numbers the registers of one function: the parameters, the argument list the backend puts after
// them, every variable and other register the code names, then the stack's slots.
function numberRegisters(operations, parameters) {
  const numbers = new Map(parameters.map((name, index) => [`n:${name}`, index]))
  numbers.set('r:arguments', parameters.length)
  let next = parameters.length + 1
  const slots = new Set()
  const keyOf = ({ name, role }) =>
    name === undefined ? `r:${role}` : `n:${name}`
  const visit = (value) => {
    if (value instanceof Register) {
      if (value.slot !== undefined) slots.add(value.slot)
      else if (!numbers.has(keyOf(value))) numbers.set(keyOf(value), next++)
    } else if (
      value &&
      typeof value === 'object' &&
      value.kind !== 'expression'
    )
      Object.values(value).forEach(visit)
  }
  operations.forEach(visit)
  const ordered = [...slots].sort((a, b) => a - b)
  const slotNumbers = new Map(ordered.map((slot, i) => [slot, next + i]))
  return {
    count: next + ordered.length,
    numbers,
    numberOf: (register) =>
      register.slot === undefined
        ? numbers.get(keyOf(register))
        : slotNumbers.get(register.slot),
  }
}

// An operation with its registers and places as numbers.
function numbered(value, numberOf, places) {
  if (value instanceof Register) return numberOf(value)
  if (value instanceof Label) return places.get(value)
  if (Array.isArray(value))
    return value.map((each) => numbered(each, numberOf, places))
  if (!value || typeof value !== 'object' || value.kind === 'expression')
    return value
  return Object.fromEntries(
    Object.entries(value).map(([field, each]) => [
      field,
      numbered(each, numberOf, places),
    ]),
  )
}

// One function as the model's frame and cases, the first at `firstPc`, and its variables' names.
function numberFunction(
  { scope, operations, parameters },
  id,
  firstPc,
  places,
) {
  const { count, numbers, numberOf } = numberRegisters(operations, parameters)
  const cases = operations.map((operation, index) => ({
    pc: firstPc + index,
    nextPc: firstPc + index + 1,
    operation: numbered(operation, numberOf, places),
  }))
  const frame = {
    id,
    startPc: places.get(scope.entry),
    regCount: count,
    paramCount: parameters.length,
    captureCount: scope.captures.length,
    hasRest: false,
  }
  const variables = [...numbers].filter(([key]) => key.startsWith('n:'))
  const names = new Map(variables.map(([key, index]) => [index, key.slice(2)]))
  return { frame, cases, names }
}

/**
 * The program as a VM switch model, and what only the bytecode tells of its variables:
 * `{ model, names, updates }`. `names` maps a function's id to a Map from register to the variable's
 * name; `updates` is record-updates.js's. `code` holds each function's instructions by key, `control`
 * its statements and jumps, `scopes` its names.
 */
export function lowerProgram({ pool }, { code, control, scopes }) {
  const places = new Map()
  const updates = newUpdates()
  let count = 0
  // A closure names the place a later function starts at, so all code is placed before any is
  // numbered.
  const lowered = [...scopes].map(([key, scope]) => {
    const { items, parameters } = lowerFunction({
      pool,
      updates,
      scopes,
      scope,
      instructions: code.get(key),
      control: control.get(key),
    })
    const operations = []
    const firstPc = count
    for (const { label, operation, dropped } of items)
      if (label) places.set(label, firstPc + operations.length)
      else if (!dropped) operations.push(operation)
    count += operations.length
    return { scope, operations, parameters, firstPc }
  })
  const cases = new Map()
  const names = new Map()
  const frames = lowered.map((written, id) => {
    const result = numberFunction(written, id, written.firstPc, places)
    cases.set(id, result.cases)
    names.set(id, result.names)
    return result.frame
  })
  const model = {
    schemaVersion: VM_SWITCH_SCHEMA,
    storage: {
      kind: 'register-machine',
      functions: frames.map(({ id, regCount, captureCount }) => ({
        id,
        registerCount: regCount,
        captureCount,
      })),
    },
    functions: { functions: frames },
    instructionsByFunction: cases,
    instructionCount: count,
  }
  return {
    model,
    names,
    updates: onlyUpdates(updates, [...scopes.keys()], names),
  }
}
