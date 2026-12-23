import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { slotArrayCandidates } from '../slot-arrays/slot-arrays.js'
import { childNodes, contextNodes, nodesUnder } from '../syntax/walks.js'

// The slot program's admission, frames and registers: the record every later step of
// `lowerSlotProgram` reads. The program keeps its storage in slot arrays (`var v = []` in a
// function, `l` in the outer one), each reached only by a literal index; the stage writes the
// program whose storage they are as one program model, rooted at the function that holds every
// slot array, so every array must be admitted or the stage refuses whole.

const { decline } = declines('fymodule-frontend')

// Each node under `root` (the root included) with its innermost function, `root` for its own code.
function innermostFunctions(root) {
  const owner = new Map()
  const visit = (node, fn) => {
    owner.set(node, fn)
    const inner = node !== root && t.isFunction(node) ? node : fn
    for (const child of childNodes(node)) visit(child, inner)
  }
  visit(root, root)
  return owner
}

// The catch registers: each try of a frame's own code holds its caught value in a register of its
// own after the frame's slots, so no temporary is ever a handler register. Map of each such try to
// `{ frame, register }`; each frame's `registerCount` grows by its tries.
function catchRegisters(innermost, frameOf) {
  const catches = new Map()
  for (const [node, fn] of innermost) {
    const frame = frameOf.get(fn)
    if (t.isTryStatement(node) && frame)
      catches.set(node, { frame: frame.id, register: frame.registerCount++ })
  }
  return catches
}

// The functions from `node` up to `root`, both included, by their parents.
function chain(node, root, parents) {
  const found = [node]
  while (node !== root) {
    node = parents.get(node)
    found.push(node)
  }
  return found
}

// Each function under `root` (itself included) with the function enclosing it.
function functionParents(root, innermost) {
  const parents = new Map()
  for (const [node, fn] of innermost)
    if (t.isFunction(node) && node !== root) parents.set(node, fn)
  return parents
}

// The root's call `!function () { … }()`: called once with no argument, no parameter, and its own
// code reading neither `this` nor `arguments`, so the driver's root function, which takes none, is
// written in its place.
function checkRoot(root, parentOf) {
  const call = parentOf.get(root)
  if (
    !t.isFunctionExpression(root) ||
    !t.isCallExpression(call) ||
    call.callee !== root ||
    call.arguments.length > 0 ||
    root.params.length > 0 ||
    root.async ||
    root.generator
  )
    decline(
      'slot-program-root',
      'The root is not a function called once with no argument and no parameter',
    )
  const readsContext = contextNodes(root.body).some(
    (node) =>
      t.isThisExpression(node) || t.isIdentifier(node, { name: 'arguments' }),
  )
  if (readsContext)
    decline('slot-program-root', "The root's own code reads this or arguments")
}

// Each node of `ast` with its parent.
function parentsOf(ast) {
  const parents = new Map()
  for (const node of nodesUnder(ast))
    for (const child of childNodes(node)) parents.set(child, node)
  return parents
}

/**
 * The slot program of `ast`, or a refusal (`fymodule-frontend`). Every slot array candidate is
 * admitted (`SlotArray.read`), or the stage refuses with that array's code. The root is the slot
 * owner whose function holds every other slot owner. The frames are the root and every function
 * between it and a function reaching a slot; a function under the root reaching none is host code.
 *
 * Returns `{ root, frames, members, catches, parents }`:
 * - `frames`: `[{ id, node, parent, arrays, registerCount, captures }]`, the root first (id 0),
 *   then in tree order. `parent` is the enclosing frame's id (null for the root); `arrays` the
 *   frame's own slot arrays, `{ name, base }`, slot k of an array register `base + k`;
 *   `registerCount` the registers its slots and catches take (temporaries come above); `captures` the
 *   registers of enclosing frames the frame or a frame inside it reaches, `{ frame, register }`,
 *   by frame then register: capture i of the frame is `captures[i]`.
 * - `members`: Map of each slot member `A[K]` to `{ frame, register }`, the frame owning the
 *   array and the register its slot is.
 * - `catches`: Map of each try statement of a frame's own code to `{ frame, register }`, the
 *   register its caught value is in, after the frame's slot registers.
 * - `parents`: Map of each node of `ast` to its parent.
 */
export function readSlotProgram(ast) {
  const arrays = slotArrayCandidates(ast)
  if (arrays.length === 0) decline('slot-program-none', 'No slot array')
  const admitted = arrays.map((array) => ({ array, members: array.read() }))
  const parentOf = parentsOf(ast)
  // The root: the owner whose function holds every other owner.
  const owners = [...new Set(arrays.map(({ owner }) => owner))]
  const holds = (outer, inner) => {
    for (let node = inner; node; node = parentOf.get(node))
      if (node === outer) return true
    return false
  }
  const root = owners.find((owner) =>
    owners.every((other) => holds(owner, other)),
  )
  if (!root)
    decline('slot-program-root', 'No slot owner holds every other slot owner')
  checkRoot(root, parentOf)
  const innermost = innermostFunctions(root)
  const parents = functionParents(root, innermost)

  // The frames: the root, every slot owner, every function reaching a slot, and every function
  // between one of them and the root.
  const isFrame = new Set([root])
  for (const owner of owners)
    for (const fn of chain(owner, root, parents)) isFrame.add(fn)
  for (const { members } of admitted)
    for (const { member } of members)
      for (const fn of chain(innermost.get(member), root, parents))
        isFrame.add(fn)
  const frameNodes = [...innermost.keys()].filter((node) => isFrame.has(node))
  const frames = frameNodes.map((node, id) => ({
    id,
    node,
    parent: null,
    arrays: [],
    registerCount: 0,
    captures: [],
  }))
  const frameOf = new Map(frames.map((frame) => [frame.node, frame]))
  for (const frame of frames)
    if (frame.node !== root)
      frame.parent = frameOf.get(parents.get(frame.node)).id

  // The registers: each array's slots from its frame's next free register.
  const members = new Map()
  for (const { array, members: found } of admitted) {
    const frame = frameOf.get(array.owner)
    const base = frame.registerCount
    const width = Math.max(-1, ...found.map(({ key }) => key)) + 1
    for (const { key } of found)
      if (!Number.isInteger(key) || key < 0)
        decline('slot-program-key', `The slot key ${key} is no array index`)
    frame.arrays.push({ name: array.name, base })
    frame.registerCount = base + width
    for (const { member, key } of found)
      members.set(member, { frame: frame.id, register: base + key })
  }

  const catches = catchRegisters(innermost, frameOf)

  // The captures: a slot of an enclosing frame, reached in a frame's own code, is captured by that
  // frame and every frame between it and the owner.
  const needed = new Map(frames.map((frame) => [frame.id, new Set()]))
  for (const [member, { frame: owner, register }] of members) {
    let frame = frameOf.get(innermost.get(member))
    while (frame.id !== owner) {
      needed.get(frame.id).add(`${owner}:${register}`)
      frame = frames[frame.parent]
    }
  }
  for (const frame of frames)
    frame.captures = [...needed.get(frame.id)]
      .map((key) => key.split(':').map(Number))
      .map(([owner, register]) => ({ frame: owner, register }))
      .sort((a, b) => a.frame - b.frame || a.register - b.register)
  return { root, frames, members, catches, parents: parentOf }
}
