import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'
import { isNameUpdate } from '../code/follow-expression.js'
import { Register } from './function-code.js'
import {
  isPostfixUpdate,
  recordMember,
  recordVariable,
} from './record-updates.js'

// Operations that compute, read and write. Each function takes `lowering`, the function being
// lowered: its `code` (function-code.js), `scope` (resolve-scopes.js) and `pool`.

const local = (name) => new Register({ name })
const argumentList = () => new Register({ role: 'arguments' })

// The closure a function's code creates, with the registers its captures name here.
export function closureOf({ scope, scopes }, key) {
  const captures = scopes.get(key).captures.map(({ owner, name }) =>
    owner === scope.key
      ? { kind: 'local', index: local(name) }
      : {
          kind: 'upvalue',
          index: scope.captures.findIndex((each) => each.name === name),
        },
  )
  return { kind: 'closure', entry: scopes.get(key).entry, captures }
}

function readName(lowering, name, start) {
  const { code, scope } = lowering
  // A function without a name is stored under its own key and read once, where the source has it.
  if (scope.closures.get(name) === name)
    return code.push(closureOf(lowering, name), start)
  const variable = scope.variables.get(name)
  if (variable.kind === 'global')
    return code.push({ kind: 'global-read', name }, start)
  if (variable.kind === 'capture')
    return code.push({ kind: 'upvalue-read', index: variable.index }, start)
  const index = variable.kind === 'local' ? local(name) : argumentList()
  return code.pushValue({ kind: 'register', index }, start)
}

export function writeName({ code, scope }, name, source) {
  const variable = scope.variables.get(name)
  if (variable.kind === 'global')
    return code.emit({ kind: 'global-write', name, source })
  if (variable.kind === 'capture')
    return code.emit({ kind: 'upvalue-write', index: variable.index, source })
  return code.copy(
    variable.kind === 'local' ? local(name) : argumentList(),
    source,
  )
}

// The target two values below name: `{ name }` for a variable, else `{ object, key }`; `start` is
// where its code starts.
export function popTarget({ code }) {
  const { stack } = code
  if (stack.at(-2)?.scope) {
    const name = code.popConstant('unresolved-name', 'A name is not constant')
    return { name, start: code.popEntry().start }
  }
  const key = code.pop()
  const object = code.pop()
  return { object, key, start: object.start }
}

function lowerRead(lowering) {
  const { code } = lowering
  const { name, object, key, start } = popTarget(lowering)
  if (name !== undefined) return readName(lowering, name, start)
  const read = {
    kind: 'property-read',
    object: object.register,
    key: key.register,
  }
  return code.push(read, start)
}

function lowerDelete(lowering) {
  const { code, scope } = lowering
  const { name, object, key, start } = popTarget(lowering)
  if (name === undefined)
    return code.push(
      {
        kind: 'property-delete',
        object: object.register,
        key: key.register,
      },
      start,
    )
  if (scope.variables.get(name).kind === 'global')
    decline('unresolved-name', `The global ${name} is deleted by its name`)
  return code.pushValue({ kind: 'literal', value: false }, start)
}

// An object or array literal is written when its last part is known, so a part moves it on. Its
// parts keep their registers until then.
function addPart({ code }, kind, parts) {
  const literal = code.stack.at(-1)
  if (literal?.producer?.operation.kind !== kind) {
    if (code.live)
      decline('unbalanced-stack', `A part is added to no ${kind} literal`)
    return
  }
  const { operation } = literal.producer
  literal.producer.dropped = true
  literal.producer = code.emit(operation)
  literal.top = Math.max(literal.top, ...parts.map(({ top }) => top))
  if (kind === 'array') operation.elements.push(parts[0].register)
  else
    operation.pairs.push({ key: parts[0].register, value: parts[1].register })
}

function lowerAssign(lowering, { leaves, update = false }) {
  const { code } = lowering
  const value = code.pop()
  if (leaves === 'object') {
    const key = code.pop()
    return addPart(lowering, 'object', [key, value])
  }
  const { name, object, key, start } = popTarget(lowering)
  if (name !== undefined) {
    recordVariable(lowering, name, value, update)
    writeName(lowering, name, value.register)
  } else {
    // Where it is not marked, only an update adds one and leaves nothing.
    const adds = leaves === null && Boolean(value.addsOne)
    recordMember(lowering, value, update || adds)
    code.emit({
      kind: 'property-write',
      object: object.register,
      key: key.register,
      value: value.register,
    })
  }
  // `++o.p` leaves nothing at run time; in the source it is an expression with this value.
  return code.pushValue({ kind: 'register', index: value.register }, start)
}

// `var x = v`, or the last step of `++x`, whose value stays.
function lowerSetOwn(lowering, { pc, operands: [k] }) {
  const { code, pool, instructions } = lowering
  const name = pool[k]
  if (!code.popEntry().scope)
    decline('unresolved-name', `${name} is not set on the scope`)
  const value = code.pop()
  const all = instructions.instructions
  const index = instructions.indexAt.get(pc)
  recordVariable(lowering, name, value, isPostfixUpdate(all, index))
  writeName(lowering, name, value.register)
  if (isNameUpdate(all, index))
    code.stack.push({ ...value, producer: null, constant: null })
}

function lowerUnary({ code }, operator) {
  const operand = code.pop()
  const { start, producer } = operand
  if (operator === 'typeof' && producer?.operation.kind === 'global-read') {
    producer.dropped = true
    return code.push(
      { kind: 'safe-typeof', name: producer.operation.name },
      start,
    )
  }
  if (operator === 'void') return code.pushValue({ kind: 'undefined' }, start)
  const source = operand.register
  return code.pushValue(
    operator === 'typeof'
      ? { kind: 'typeof', source }
      : { kind: 'unary', operator, source },
    start,
  )
}

function lowerBinary({ code }, operator) {
  const right = code.pop()
  const left = code.pop()
  const operands = { left: left.register, right: right.register }
  const value = { kind: 'binary', operator, ...operands }
  const result = code.pushValue(value, left.start)
  result.addsOne =
    ['+', '-'].includes(operator) && (right.constant?.value ?? 1) === 1
}

const VALUES = {
  constant: ({ code, pool }, [k]) => code.pushConstant(pool[k]),
  integer: ({ code }, [value]) => code.pushConstant(value),
  regexp: ({ code, pool }, [k, k2]) =>
    code.pushValue({
      kind: 'expression',
      node: t.regExpLiteral(pool[k], pool[k2] ?? ''),
    }),
  scope: ({ code }) => code.pushScope(),
  this: ({ code }) => code.pushValue({ kind: 'this' }),
  object: ({ code }) => code.push({ kind: 'object', pairs: [] }),
  array: ({ code }) => code.push({ kind: 'array', elements: [] }),
  discard: ({ code }) => code.popEntry(),
  read: (lowering) => lowerRead(lowering),
  delete: (lowering) => lowerDelete(lowering),
  append: (lowering) => addPart(lowering, 'array', [lowering.code.pop()]),
  'set-own': (lowering, operands, operation, instruction) =>
    lowerSetOwn(lowering, instruction),
  assign: (lowering, operands, operation) => lowerAssign(lowering, operation),
  binary: (lowering, operands, { operator }) => lowerBinary(lowering, operator),
  unary: (lowering, operands, { operator }) => lowerUnary(lowering, operator),
  debugger: ({ code }) => code.emit({ kind: 'debugger' }),
}

/** Lowers an operation that only computes, reads or writes; false when it is not one. */
export function lowerValue(lowering, instruction) {
  const { operation, operands } = instruction
  const lower = VALUES[operation.kind]
  if (!lower) return false
  lower(lowering, operands, operation, instruction)
  return true
}
