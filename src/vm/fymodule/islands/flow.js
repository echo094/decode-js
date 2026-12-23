import { NESTED, binary, constant, show, unary } from './values.js'

// An island's control flow, read from its evaluated instructions: each function starts at PC 0
// or at a closure's entry; a path through an instruction's effects ends at the PC it sets, at
// `pc + 1` when it sets none, or at a throw. Along the paths, the depth of every owner stack and
// the owner names holding a constant propagate to a fixpoint; a stack whose depth differs where
// paths join, a pop below zero or a splice of an unknown count refuses the island.

const nonzero = (depth) =>
  JSON.stringify([...depth].filter(([, n]) => n !== 0).sort())

class FlowRefusal extends Error {}

// A value with the known constants put in (`consts`: owner names, and `R<i>` for registers), or
// null when it does not fold to a constant.
export function foldValue(value, consts) {
  const known = (key) => (consts.has(key) ? constant(consts.get(key)) : null)
  switch (value?.k) {
    case 'const':
      return value
    case 'own':
      return known(value.name)
    case 'reg':
      return known(`R${value.i}`)
    case 'op': {
      const a = foldValue(value.a, consts)
      const b = a && foldValue(value.b, consts)
      const folded = b && binary(value.o, a, b)
      return folded?.k === 'const' ? folded : null
    }
    case 'un': {
      const a = foldValue(value.a, consts)
      const folded = a && unary(value.o, a)
      return folded?.k === 'const' ? folded : null
    }
    case 'cond': {
      const test = foldValue(value.test, consts)
      return test && foldValue(test.v ? value.a : value.b, consts)
    }
    default:
      return null
  }
}

function fail(code, detail) {
  const error = new FlowRefusal(code)
  error.detail = detail
  throw error
}

// The count a splice `stack.splice(stack.length - n)` removes, or null.
function spliceCount(effect, consts) {
  const from = effect.from
  const fromEnd =
    from?.k === 'op' &&
    from.o === '-' &&
    from.a.k === 'len' &&
    from.a.of === effect.stack.name
  if (!fromEnd) return null
  if (from.b.k === 'const') return from.b.v
  if (from.b.k === 'own' && consts.has(from.b.name))
    return consts.get(from.b.name)
  return null
}

// The next PC a PC write gives: `PC + k`, a constant, or a two-way `PC + (c ? a : b)`.
function targets(value, pc) {
  const fromPc =
    value.k === 'op' &&
    value.o === '+' &&
    value.a.k === 'own' &&
    value.a.role === 'pc'
  if (fromPc && value.b.k === 'const') return [pc + value.b.v]
  const twoWay =
    fromPc &&
    value.b.k === 'cond' &&
    value.b.a.k === 'const' &&
    value.b.b.k === 'const'
  if (twoWay) return [pc + value.b.a.v, pc + value.b.b.v]
  if (value.k === 'const') return [value.v]
  if (value.k === 'own' && value.role === 'pc') return []
  return null
}

class Paths {
  constructor(pc) {
    this.pc = pc
    this.out = []
  }

  step(state, effect) {
    const stack = effect.stack?.k === 'own' ? effect.stack.name : null
    const change = (n) =>
      state.depth.set(stack, (state.depth.get(stack) ?? 0) + n)
    if (effect.op === 'push' && stack) change(1)
    if (effect.op === 'pop' && stack) change(-1)
    if (effect.op === 'splice' && stack) {
      const n = spliceCount(effect, state.consts)
      if (n === null)
        fail('island-stack', `pc ${this.pc} splices ${show(effect.from)}`)
      change(-n)
    }
    if (stack && state.depth.get(stack) < 0)
      fail('island-stack', `pc ${this.pc} empties ${stack}`)
    if (effect.op === 'own-write') this.ownWrite(state, effect)
    if (effect.op === 'register' || effect.op === 'closure') {
      const folded =
        effect.op === 'register' && foldValue(effect.value, state.consts)
      state.later.set(
        `R${effect.index ?? effect.register}`,
        folded ? folded.v : undefined,
      )
    }
  }

  // An owner name's write is seen at once; a reset name's, as a register's, only from the next
  // instruction, since inside one instruction either is its value on entry.
  ownWrite(state, effect) {
    const folded = foldValue(effect.value, state.consts)
    if (effect.role === 'reset') state.later.set(effect.name, folded?.v)
    else if (folded) state.consts.set(effect.name, folded.v)
    else state.consts.delete(effect.name)
  }

  // Runs `effects` from `state`, the PC set so far `next` (null: none), into `this.out`.
  run(effects, state, next) {
    const s = {
      depth: new Map(state.depth),
      consts: new Map(state.consts),
      later: new Map(state.later),
    }
    let to = next
    for (const [k, effect] of effects.entries()) {
      this.step(s, effect)
      if (effect.op === 'throw' || effect.op === 'unbound') return
      const rest = effects.slice(k + 1)
      if (effect.op === 'if') {
        this.run([...effect.then, ...rest], s, to)
        this.run([...effect.else, ...rest], s, to)
        return
      }
      if (effect.op === 'try-finally') {
        this.run([...effect.body, ...effect.finally, ...rest], s, to)
        return
      }
      if (effect.op !== 'pc') continue
      const found = targets(effect.value, this.pc)
      if (!found)
        fail('island-flow', `pc ${this.pc} sets PC to ${show(effect.value)}`)
      if (found.length > 1) {
        for (const target of found) this.run(rest, s, target)
        return
      }
      if (found.length) to = found[0]
    }
    // The instruction's register and reset writes take effect for the next one.
    const consts = new Map(s.consts)
    for (const [key, v] of s.later)
      if (v === undefined) consts.delete(key)
      else consts.set(key, v)
    this.out.push({
      state: { depth: s.depth, consts },
      next: (to ?? this.pc) + 1,
    })
  }
}

// One function's flow from `entry`: per PC its state on entry and its successors.
function functionFlow(entry, instructions, initial, depth = new Map()) {
  const states = new Map()
  const successors = new Map()
  const queue = [[entry, { depth: new Map(depth), consts: new Map(initial) }]]
  while (queue.length) {
    const [pc, incoming] = queue.shift()
    const instruction = instructions.get(pc)
    if (!instruction) fail('island-flow', `pc ${pc} is outside the bytecode`)
    let state = incoming
    if (states.has(pc)) {
      const old = states.get(pc)
      if (nonzero(old.depth) !== nonzero(incoming.depth))
        fail('island-stack', `pc ${pc} is reached at two depths`)
      const consts = new Map(
        [...old.consts].filter(([k, v]) => incoming.consts.get(k) === v),
      )
      if (consts.size === old.consts.size) continue
      state = { depth: old.depth, consts }
    }
    states.set(pc, state)
    const paths = new Paths(pc)
    paths.run(instruction.effects, state, null)
    successors.set(pc, [...new Set(paths.out.map((p) => p.next))])
    for (const p of paths.out) queue.push([p.next, p.state])
  }
  return { entry, states, successors }
}

/** The entries of an island's functions: the root's, then every closure's. */
function functionEntries(instructions, root) {
  const entries = new Set([root])
  const visit = (effects) => {
    for (const effect of effects) {
      if (effect.op === 'closure' && effect.entry === root)
        fail('island-flow', `closure entry ${root} is the root's`)
      if (effect.op === 'closure') entries.add(effect.entry)
      for (const key of NESTED) if (effect[key]) visit(effect[key])
    }
  }
  for (const { effects } of instructions.values()) visit(effects)
  return [...entries]
}

/**
 * The flow from `pc` started in `state` (`{ depth, consts }`): `{ states, successors }`, or
 * `{ refusal, detail }`. For the code only an exception reaches (a try's catch body) and the code
 * after a try.
 */
export function flowFrom(instructions, pc, state) {
  try {
    return functionFlow(pc, instructions, state.consts, state.depth)
  } catch (error) {
    if (!(error instanceof FlowRefusal)) throw error
    return { refusal: error.message, detail: error.detail }
  }
}

/**
 * The flow of an island's functions, or `{ refusal, detail }`: `{ functions }`, each
 * `{ entry, states, successors }` with `states` a Map from PC to `{ depth, consts }` on entry
 * (owner stack name to depth; owner name, or `R<i>` for a register, to its constant) and
 * `successors` a Map from PC to PCs. `instructions` is a Map from PC to `{ effects }`, every
 * instruction evaluated; `initial` gives the constants a function starts with: `{ root, closure }`,
 * each a Map (the owner's and a new frame's reset values). `root` is the root's entry PC (the
 * owner's start call's); `entries`, when given, replaces the functions' entries (the root's and
 * the closures'), each started as a closure.
 */
export function readFlow(instructions, initial, { root = 0, entries } = {}) {
  try {
    const starts = entries ?? functionEntries(instructions, root)
    return {
      functions: starts.map((entry, k) =>
        functionFlow(
          entry,
          instructions,
          k === 0 && !entries ? initial.root : initial.closure,
        ),
      ),
    }
  } catch (error) {
    if (!(error instanceof FlowRefusal)) throw error
    return { refusal: error.message, detail: error.detail }
  }
}
