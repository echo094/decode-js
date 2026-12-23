import * as t from '@babel/types'
import { readDispatch, specializeHandler } from './dispatch.js'
import { evaluateHandler } from './evaluate.js'
import { readFlow } from './flow.js'
import { readFrame } from './frame.js'
import { IslandNames } from './names.js'
import { readOwner } from './owner.js'
import { foldStringSites, readBlobs } from './strings.js'
import { HandlerRefusal } from './values.js'
import { hostOccurrences } from '../host-names/host-names.js'
import { isWrite } from '../host-names/writes.js'

// Everything the island decoder knows of one island, read without running it: its frame, its
// dispatch, its blobs, each instruction's effects (its handler specialized for its flag word and
// evaluated with its operands), the string sites folded, and its control flow.

// The value of a bytecode word: a number literal, `-<literal>`, or a name the fill's own sequence
// sets to one before the push.
function wordValues(island) {
  const named = new Map()
  const fill = island.fill.statement.expression
  for (const x of t.isSequenceExpression(fill) ? fill.expressions : [fill]) {
    if (
      !t.isAssignmentExpression(x, { operator: '=' }) ||
      !t.isIdentifier(x.left)
    )
      continue
    const value = literal(x.right)
    if (value === null) named.delete(x.left.name)
    else named.set(x.left.name, value)
  }
  return island.fill.words.map((w) =>
    t.isIdentifier(w) ? (named.get(w.name) ?? null) : literal(w),
  )
}

function literal(node) {
  if (t.isNumericLiteral(node)) return node.value
  const negative =
    t.isUnaryExpression(node, { operator: '-' }) &&
    t.isNumericLiteral(node.argument)
  return negative ? -node.argument.value : null
}

// The role of an owner name: a frame role, a blob, or plain storage.
function rolesOf(frame, { blobs, views }) {
  const roles = new Map()
  for (const role of [
    'registers',
    'pc',
    'arguments',
    'scope',
    'returnFlag',
    'exceptionFlag',
  ])
    roles.set(frame[role], role)
  for (const name of frame.frameStacks) roles.set(name, 'frame-stack')
  for (const name of frame.reset) roles.set(name, 'reset')
  for (const name of blobs.keys()) roles.set(name, 'blob')
  for (const name of views.keys()) roles.set(name, 'view')
  return roles
}

// The owner's constants: names its declarator sets to a literal that nothing in the owner (its
// interpreter included) writes again, and that play no frame role.
function ownerConstants(island, roles) {
  const literals = new Map()
  for (const statement of island.owner.body.body) {
    if (!t.isVariableDeclaration(statement)) continue
    for (const d of statement.declarations) {
      const literal = t.isLiteral(d.init) && !t.isTemplateLiteral(d.init)
      if (literal && !roles.has(d.id.name))
        literals.set(d.id.name, { value: d.init.value, declarator: d })
    }
  }
  const written = new Set()
  for (const found of hostOccurrences(island.owner, new Set(literals.keys()))) {
    const { name } = found.node
    if (isWrite(found) && literals.get(name).declarator !== found.parent)
      written.add(name)
  }
  return new Map(
    [...literals]
      .filter(([name]) => !written.has(name))
      .map(([name, { value }]) => [name, value]),
  )
}

// The constants a function starts with: the owner's constants, and a new frame's reset literals;
// for the root, the literals the reset names hold at the owner's start call.
function initialConstants(island, frame, roles, owner) {
  const constants = ownerConstants(island, roles)
  const closure = new Map([...constants, ...Object.entries(frame.resetValues)])
  const root = new Map([...constants, ...owner.resets])
  return { root, closure }
}

function evaluateAll(island, context, words) {
  const instructions = new Map()
  for (let pc = 0; 4 * pc + 3 < words.length; pc++) {
    const [flag, ...operands] = words.slice(4 * pc, 4 * pc + 4)
    if ([flag, ...operands].some((w) => w === null))
      return { refusal: 'island-word', detail: `pc ${pc}` }
    try {
      const handler = specializeHandler(context.dispatch, flag)
      instructions.set(pc, {
        flag,
        operands,
        effects: evaluateHandler(context, handler, operands),
      })
    } catch (error) {
      if (!(error instanceof HandlerRefusal)) throw error
      return { refusal: 'island-handler', detail: `pc ${pc}: ${error.message}` }
    }
  }
  return { instructions }
}

/**
 * Reads `island` (a `findIslands` record) of a program whose outer function is `top` with
 * `helpers` (`readPrelude`). Returns `{ refusal, detail }` or `{ frame, owner, dispatch, blobs,
 * views, instructions, strings, flow }`: `owner` the `readOwner` result, `instructions` a Map from
 * PC to `{ flag, operands, effects }`,
 * `strings` the count of string sites folded, `flow` the `readFlow` result; `initial` the
 * constants a function starts with (`{ root, closure }`), `context` the evaluation context.
 */
export function readIsland(island, top, helpers) {
  const names = new IslandNames(island, top, helpers)
  const frame = readFrame(island, names)
  if (frame.refusal)
    return { refusal: frame.refusal, detail: frame.missing?.join(', ') }
  const dispatch = readDispatch(island)
  if (dispatch.refusal) return { refusal: dispatch.refusal }
  const data = readBlobs(island, names)
  const context = {
    dispatch,
    names,
    roles: rolesOf(frame, data),
    blobs: data.blobs,
    views: data.views,
    interpreterName: island.interpreter.id?.name,
  }
  const evaluated = evaluateAll(island, context, wordValues(island))
  if (evaluated.refusal) return evaluated
  const { instructions } = evaluated
  const strings = foldStringSites(island, instructions)
  const owner = readOwner(island, names, frame)
  if (owner.refusal) return owner
  const initial = initialConstants(island, frame, context.roles, owner)
  const flow = readFlow(instructions, initial, { root: owner.start })
  if (flow.refusal) return flow
  return {
    frame,
    owner,
    dispatch,
    blobs: data.blobs,
    views: data.views,
    instructions,
    strings,
    flow,
    initial,
    context,
  }
}
