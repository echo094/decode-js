import { VM_SWITCH_SCHEMA } from '../../switch/model/model.js'
import { flowFrom, readFlow } from './flow.js'
import { InstructionLowering } from './lower-effects.js'
import { LoweringRefusal } from './lowering-refusal.js'
import { readTryProtocol } from './try-protocol.js'

// A read island (`readIsland`'s record) written as a program model: one function per island function,
// each instruction it reaches lowered into cases, the instructions no function reaches lowered
// from their own entries into the root, so the model keeps them and the backend drops what no path
// runs. Registers: 0 the rest parameter (the frame's arguments), then the island's registers, the
// return slot, the reset names, the operand stack's slots, temporaries.

class Label {
  constructor() {
    this.pc = null
  }
}

// The cases of the whole model share one PC counter, so every PC is unique.
class Cases {
  constructor() {
    this.nextPc = 0
  }
}

class FunctionBuilder {
  constructor({ id, entry, cases, frame, islandRegisters, starts }) {
    this.id = id
    this.entry = entry
    this.shared = cases
    this.cases = []
    this.starts = starts
    this.returnStack = frame.frameStacks[0]
    this.returnTag = frame.returnTag
    this.islandRegisters = islandRegisters
    this.registers = 1 + islandRegisters
    this.returnSlot = this.registers++
    this.resets = new Map(frame.reset.map((name) => [name, this.registers++]))
    this.slots = new Map()
    this.labels = new Map()
    this.targets = []
    this.closures = []
    this.lowered = new Set()
    // The bytecode tries: per PC of a try's body, catch body or join, `{ attempt, region }`.
    this.regions = new Map()
    this.protocol = null
    this.pendingRegions = []
  }

  emit(operation) {
    const pc = this.shared.nextPc++
    this.cases.push({ pc, nextPc: pc + 1, operation })
    for (const label of this.pending ?? []) label.pc = pc
    this.pending = []
    return pc
  }

  register() {
    return this.registers++
  }

  islandRegister(index) {
    if (index >= this.islandRegisters)
      throw new LoweringRefusal('island-lower-register', String(index))
    return 1 + index
  }

  resetRegister(name) {
    if (!this.resets.has(name))
      throw new LoweringRefusal('island-lower-reset', name)
    return this.resets.get(name)
  }

  slot(stack, depth) {
    const key = `${stack}:${depth}`
    if (!this.slots.has(key)) this.slots.set(key, this.registers++)
    return this.slots.get(key)
  }

  label() {
    return new Label()
  }

  // `label` names the next case emitted.
  place(label) {
    this.pending = [...(this.pending ?? []), label]
  }

  instructionLabel(pc) {
    if (!this.labels.has(pc)) this.labels.set(pc, new Label())
    return this.labels.get(pc)
  }

  jump(label) {
    const operation = { kind: 'jump', target: null }
    this.targets.push({ operation, label })
    this.emit(operation)
  }

  branch(condition, when, label) {
    const operation = { kind: 'branch', condition, when, target: null }
    this.targets.push({ operation, label })
    this.emit(operation)
  }

  closure(destination, entry) {
    const operation = {
      kind: 'closure',
      destination,
      entry: null,
      captures: [],
    }
    this.closures.push({ operation, entry })
    this.emit(operation)
  }
}

// The highest island register any effect names, plus one.
function registerCount(instructions) {
  let count = 0
  const visit = (value) => {
    if (!value || typeof value !== 'object') return
    if (value.k === 'reg') count = Math.max(count, value.i + 1)
    if (value.op === 'register' || value.op === 'closure')
      count = Math.max(count, (value.index ?? value.register) + 1)
    for (const v of Object.values(value))
      if (Array.isArray(v)) v.forEach(visit)
      else visit(v)
  }
  for (const { effects } of instructions.values()) visit(effects)
  return count
}

// The instructions no function reaches, each region read from its first PC: `[entry, states]`.
function unreachedRegions(read, functions, protocol) {
  // Reached: what any function lowered (a try's regions included) and the protocol's own PCs.
  const reached = new Set(protocol.skipped)
  for (const fn of functions) for (const pc of fn.lowered) reached.add(pc)
  for (const f of read.flow.functions)
    for (const pc of f.states.keys()) reached.add(pc)
  const regions = []
  for (const pc of [...read.instructions.keys()].sort((a, b) => a - b)) {
    if (reached.has(pc)) continue
    const flow = readFlow(read.instructions, read.initial, { entries: [pc] })
    if (flow.refusal)
      throw new LoweringRefusal('island-unreached', `pc ${pc}: ${flow.detail}`)
    const [region] = flow.functions
    for (const p of region.states.keys()) reached.add(p)
    regions.push(region)
  }
  return regions
}

function entryCases(fn, initial) {
  fn.emit({
    kind: 'assign',
    destination: fn.returnSlot,
    value: { kind: 'undefined' },
  })
  for (const [name, index] of fn.resets) {
    const value = initial.get(name)
    fn.emit({
      kind: 'assign',
      destination: index,
      value:
        value === undefined
          ? { kind: 'undefined' }
          : { kind: 'literal', value },
    })
  }
  fn.jump(fn.instructionLabel(fn.entry))
}

function lowerStates(fn, read, states) {
  for (const [pc, state] of [...states].sort((a, b) => a[0] - b[0])) {
    if (fn.lowered.has(pc) || fn.protocol?.skipped.has(pc)) continue
    fn.lowered.add(pc)
    fn.place(fn.instructionLabel(pc))
    const attempt = fn.protocol?.entries.get(pc)
    if (attempt) lowerTryEntry(fn, read, attempt, state)
    else
      new InstructionLowering(
        fn,
        pc,
        read.instructions.get(pc).effects,
        state,
      ).lower()
  }
}

// A try's entry: `catch-setup` to a case that goes to the catch body (the caught value in the
// try's exception register), then a jump into the body; the catch body and the code after the try
// are lowered from flows started in the entry's state, and each region's PCs are marked.
function lowerTryEntry(fn, read, attempt, state) {
  attempt.exception = fn.register()
  const caught = fn.label()
  const operation = {
    kind: 'catch-setup',
    target: null,
    exceptionRegister: attempt.exception,
  }
  fn.targets.push({ operation, label: caught })
  fn.emit(operation)
  fn.jump(fn.instructionLabel(attempt.body))
  fn.place(caught)
  fn.jump(fn.instructionLabel(attempt.catchBody))
  const region = (pc, kind) => {
    const flow = flowFrom(read.instructions, pc, state)
    if (flow.refusal) throw new LoweringRefusal(flow.refusal, flow.detail)
    for (const p of flow.states.keys()) {
      if (fn.regions.has(p) && fn.regions.get(p).region !== kind)
        throw new LoweringRefusal('island-try', `pc ${p} in two regions`)
      fn.regions.set(p, { attempt, region: kind })
    }
    return flow.states
  }
  region(attempt.body, 'body')
  fn.pendingRegions.push(
    region(attempt.catchBody, 'catch'),
    region(attempt.join, 'after'),
  )
}

// The protocol of an island: the try entries by PC, and the PCs the protocol alone runs (the
// handler push, the handler, the catch entry, the protocol's finally).
function protocolOf(read) {
  const protocol = readTryProtocol(read, read.context)
  if (protocol.refusal)
    throw new LoweringRefusal(protocol.refusal, protocol.detail)
  const entries = new Map()
  const skipped = new Set()
  for (const attempt of protocol.tries) {
    entries.set(attempt.entry, attempt)
    skipped.add(attempt.entry + 1)
    for (let pc = attempt.handler; pc <= attempt.finallyPc; pc++)
      skipped.add(pc)
  }
  return { roles: protocol.roles, entries, skipped }
}

/**
 * The program model of a read island (`readIsland`'s result), or `{ refusal, detail }`.
 */
export function lowerIsland(read) {
  try {
    const cases = new Cases()
    const islandRegisters = registerCount(read.instructions)
    const protocol = protocolOf(read)
    const starts = new Map()
    const functions = read.flow.functions.map(
      (f, id) =>
        new FunctionBuilder({
          id,
          entry: f.entry,
          cases,
          frame: read.frame,
          islandRegisters,
          starts,
        }),
    )
    for (const [k, fn] of functions.entries()) {
      starts.set(fn.entry, fn)
      fn.protocol = protocol
      fn.startPc = cases.nextPc
      entryCases(fn, k === 0 ? read.initial.root : read.initial.closure)
      lowerStates(fn, read, read.flow.functions[k].states)
      while (fn.pendingRegions.length)
        lowerStates(fn, read, fn.pendingRegions.shift())
    }
    functions[0].unreached = true
    for (const region of unreachedRegions(read, functions, protocol))
      lowerStates(functions[0], read, region.states)
    return { model: assemble(functions) }
  } catch (error) {
    if (!(error instanceof LoweringRefusal)) throw error
    return { refusal: error.message, detail: error.detail }
  }
}

function assemble(functions) {
  for (const fn of functions) {
    for (const { operation, label } of fn.targets) {
      if (label.pc === null)
        throw new LoweringRefusal('island-lower-label', `function ${fn.id}`)
      operation.target = label.pc
    }
    for (const { operation, entry } of fn.closures) {
      const child = fn.starts.get(entry)
      if (!child)
        throw new LoweringRefusal('island-lower-closure', `entry ${entry}`)
      operation.entry = child.startPc
    }
    if (fn.pending?.length)
      throw new LoweringRefusal('island-lower-label', 'a label at the end')
  }
  return {
    schemaVersion: VM_SWITCH_SCHEMA,
    storage: {
      kind: 'register-machine',
      functions: functions.map((fn) => ({
        id: fn.id,
        registerCount: fn.registers,
        captureCount: 0,
      })),
    },
    functions: {
      functions: functions.map((fn) => ({
        id: fn.id,
        startPc: fn.startPc,
        regCount: fn.registers,
        paramCount: 1,
        captureCount: 0,
        hasRest: true,
      })),
    },
    instructionsByFunction: new Map(functions.map((fn) => [fn.id, fn.cases])),
    instructionCount: functions.reduce((n, fn) => n + fn.cases.length, 0),
  }
}
