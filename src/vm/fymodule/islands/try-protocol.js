import * as t from '@babel/types'
import { evaluateWithLocals } from './evaluate.js'
import { foldValue } from './flow.js'
import { HandlerRefusal, NESTED } from './values.js'

// The bytecode try protocol, read by what the interpreter does with it. The interpreter's catch
// clause wraps what it caught in a completion record of the throw type, gives up when the marker
// stack's top is the no-handler marker, keeps a record that is not of the normal type on the
// record stack's top, and resumes at the PC it pops from the handler-PC stack plus one. Each
// bytecode try is an entry pushing a marker and a record slot, the next instruction pushing its PC
// (the handler) and jumping into the body, a handler that selects the catch body on the throw
// type, a catch-body entry pushing its PC (the protocol's finally) and jumping into it, and the
// finally, after which the code joins.

const CAUGHT = Object.freeze({ k: 'caught' })

const flat = (effects) =>
  effects.flatMap((e) => [
    e,
    ...NESTED.flatMap((key) => (e[key] ? flat(e[key]) : [])),
  ])

const isTop = (stack, key) =>
  key?.k === 'op' &&
  key.o === '-' &&
  key.a.k === 'len' &&
  key.a.of === stack &&
  key.b.k === 'const' &&
  key.b.v === 1

// The catch clause's roles: `{ markers, none, records, normal, throws, handlers, record }`, or null.
function catchRoles(context, handler, constants) {
  const name = handler.param?.name
  const body = handler.body.body
  const store = body.at(-1)
  const uncaught = body.at(-2)
  if (!name || !t.isExpressionStatement(store) || !t.isIfStatement(uncaught))
    return null
  const locals = new Map([[name, CAUGHT]])
  const run = (statement) =>
    flat(evaluateWithLocals(context, [statement], locals))
  const stored = run(store)
  const tested = run(t.expressionStatement(uncaught.test))
  const write = stored.find(
    (e) => e.op === 'write' && e.value === CAUGHT && e.object.k === 'own',
  )
  const pop = stored.find((e) => e.op === 'pop' && e.stack.k === 'own')
  const pcSet = stored.find((e) => e.op === 'pc' && e.value === pop?.result)
  const condition = stored.find((e) => e.op === 'if')?.test
  const record = tested.find((e) => e.op === 'record' && e.args[1] === CAUGHT)
  const marker = tested.find(
    (e) =>
      e.op === 'read' && e.object.k === 'own' && isTop(e.object.name, e.key),
  )
  const value = (v) => foldValue(v, constants)?.v
  if (
    !write ||
    !pcSet ||
    !isTop(write.object.name, write.key) ||
    !record ||
    !marker
  )
    return null
  const normal =
    condition?.k === 'op' && condition.o === '!='
      ? value(condition.b)
      : undefined
  const none = value(noneMarker(uncaught.test, marker.object.name))
  if (normal === undefined || none === undefined) return null
  return {
    markers: marker.object.name,
    none,
    records: write.object.name,
    normal,
    throws: value(record.args[0]),
    handlers: pop.stack.name,
    fields: record.fields,
  }
}

// The no-handler marker: the name the uncaught test compares a read of the marker stack with,
// `(x = markers[…]) == none`.
function noneMarker(test, markers) {
  let found = null
  t.traverseFast(test, (n) => {
    if (found || !t.isBinaryExpression(n, { operator: '==' })) return
    const left = t.isAssignmentExpression(n.left) ? n.left.right : n.left
    const right = t.isAssignmentExpression(n.right) ? n.right.right : n.right
    const reads =
      t.isMemberExpression(left) &&
      t.isIdentifier(left.object, { name: markers })
    if (reads && t.isIdentifier(right)) found = { k: 'own', name: right.name }
  })
  return found
}

const pushes = (effect, stack) =>
  effect?.op === 'push' &&
  effect.stack.k === 'own' &&
  effect.stack.name === stack

// The PC an instruction's effects jump to (`PC + k` or a constant), or null.
function jumpOf(effects, pc) {
  const set = effects.find((e) => e.op === 'pc')
  const v = set?.value
  if (v?.k === 'const') return v.v
  const relative =
    v?.k === 'op' &&
    v.o === '+' &&
    v.a.k === 'own' &&
    v.a.role === 'pc' &&
    v.b.k === 'const'
  return relative ? pc + v.b.v : null
}

// `[push handlers <PC>, PC = target]`: the PC after the jump, or null.
function handlerPush(instruction, pc, roles) {
  const [push, set, ...rest] = instruction?.effects ?? []
  const ok =
    !rest.length &&
    pushes(push, roles.handlers) &&
    push.value.k === 'own' &&
    push.value.role === 'pc' &&
    set?.op === 'pc'
  const target = ok ? jumpOf([set], pc) : null
  return target === null ? null : target + 1
}

// The tries of an island: each `{ entry, body, handler, catchEntry, catchBody, finallyPc, join }`.
function readTries(instructions, roles, constants) {
  const tries = []
  for (const [pc, instruction] of instructions) {
    const [marker, slot, ...rest] = instruction.effects
    const enters =
      !rest.length &&
      pushes(marker, roles.markers) &&
      pushes(slot, roles.records) &&
      foldValue(marker.value, constants)?.v !== roles.none
    if (!enters) continue
    const body = handlerPush(instructions.get(pc + 1), pc + 1, roles)
    if (body === null) throw new HandlerRefusal(`try at ${pc}: no handler push`)
    let catchEntry = pc + 2
    while (
      instructions.has(catchEntry) &&
      handlerPush(instructions.get(catchEntry), catchEntry, roles) === null
    )
      catchEntry++
    const catchBody = handlerPush(
      instructions.get(catchEntry),
      catchEntry,
      roles,
    )
    if (catchBody === null)
      throw new HandlerRefusal(`try at ${pc}: no catch entry`)
    const finallyPc = catchEntry + 1
    const [first, second] = instructions.get(finallyPc)?.effects ?? []
    const pops = (e, stack) =>
      e?.op === 'pop' && e.stack.k === 'own' && e.stack.name === stack
    if (!pops(first, roles.markers) || !pops(second, roles.records))
      throw new HandlerRefusal(
        `try at ${pc}: no protocol finally at ${finallyPc}`,
      )
    tries.push({
      entry: pc,
      body,
      handler: pc + 2,
      catchEntry,
      catchBody,
      finallyPc,
      join: finallyPc + 1,
    })
  }
  return tries
}

/**
 * The bytecode try protocol of a read island: `{ roles, tries }`, `tries` empty when the island
 * has none; or `{ refusal, detail }`. `context` is the evaluation context `readIsland` used.
 */
export function readTryProtocol(read, context) {
  const constants = read.initial.root
  try {
    const roles = catchRoles(context, read.dispatch.handler, constants)
    if (!roles) return { roles: null, tries: [] }
    return { roles, tries: readTries(read.instructions, roles, constants) }
  } catch (error) {
    if (!(error instanceof HandlerRefusal)) throw error
    return { refusal: 'island-try', detail: error.message }
  }
}
