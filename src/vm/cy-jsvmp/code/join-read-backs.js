import { followExpression } from './follow-expression.js'
import { skipsOf } from './recover-control.js'
import { sameRun } from './same-run.js'

// Where an assignment leaves no value, the compiler reads its target again to have one. The store and
// that read become one instruction here, an assignment that leaves its value.

const ASSIGN = { kind: 'assign', leaves: 'value', operands: 0 }

const codeOf = (instructions, length) => ({
  instructions,
  indexAt: new Map(instructions.map(({ pc }, index) => [pc, index])),
  length,
})

// Where each place that jumps lead forward to is first jumped to from.
function firstJumps(instructions) {
  const from = new Map()
  for (const { pc, end, operation, operands } of instructions) {
    if (!['jump', 'jump-if', 'jump-keeping'].includes(operation.kind)) continue
    const to = end + operands[0]
    if (to > pc && !from.has(to)) from.set(to, pc)
  }
  return from
}

// The index the shortest whole code ending before `index` starts at that leaves `count` values. Code
// that something before it jumps into is only the last arm of a longer one, and with `sequences` code after
// a discard is only the last part of one.
function startOf(code, skips, index, count, sequences = false) {
  const { pc: to } = code.instructions[index]
  const jumps = firstJumps(code.instructions)
  let entered = jumps.get(to) ?? to
  for (let at = index - 1; at >= 0; at--) {
    const { pc } = code.instructions[at]
    const isPart =
      sequences && code.instructions[at - 1]?.operation.kind === 'discard'
    if (entered >= pc && !isPart) {
      const { values } = followExpression(code, skips, pc, to)
      if (values === count) return at
    }
    entered = Math.min(entered, jumps.get(pc) ?? pc)
  }
  return -1
}

// `list[counter]`, the value a `for...in` stores in its target.
function isEnumeratedKey(value, pool, prefix) {
  const [scope, constant] = value
  const name = constant && pool[constant.operands[0]]
  return (
    value.length === 7 &&
    scope.operation.kind === 'scope' &&
    constant.operation.kind === 'constant' &&
    prefix !== undefined &&
    String(name).startsWith(prefix)
  )
}

// `target + 1` or `target - 1`, which is also what `++target` stores.
function stepsTarget(value, target) {
  const [read, one, sum] = value.slice(-3)
  return (
    value.length === target.length + 3 &&
    sameRun(value.slice(0, target.length), target) &&
    read.operation.kind === 'read' &&
    one.operation.kind === 'constant' &&
    ['+', '-'].includes(sum.operation.operator)
  )
}

class Joining {
  constructor(code, pool, { prefix, updatesReadBack }) {
    this.raw = code
    this.pool = pool
    this.prefix = prefix
    this.updatesReadBack = updatesReadBack
    this.skips = skipsOf(code.instructions)
    // The instructions so far, joined, and the raw index each starts at.
    this.done = []
    this.starts = []
  }

  // The instruction after the read-back of the store at raw index `at`, or `at + 1` without one.
  endOfReadBack(at) {
    const { instructions } = this.raw
    const store = instructions[at]
    const here = codeOf([...this.done, store], this.raw.length)
    const index = this.done.length
    const value = startOf(here, this.skips, index, 1, true)
    const target = value < 0 ? -1 : startOf(here, this.skips, value, 2)
    if (target < 0) return at + 1
    const from = this.starts[target]
    const to = this.starts[value]
    const written = instructions.slice(from, to)
    const again = instructions.slice(at + 1, at + 1 + written.length)
    const read = instructions[at + 1 + written.length]
    if (read?.operation.kind !== 'read' || !sameRun(written, again))
      return at + 1
    const stored = instructions.slice(to, at)
    if (isEnumeratedKey(stored, this.pool, this.prefix)) return at + 1
    if (
      !this.updatesReadBack &&
      stepsTarget(stored, written) &&
      this.startsStatement(read.end)
    )
      return at + 1
    return at + written.length + 2
  }

  // Whether what leaves a value just before `pc` is part of a statement that starts with it: the code
  // there returns the value, or takes it and none before it. One that only discards it uses no value.
  startsStatement(pc) {
    const { instructions, indexAt, length } = this.raw
    const next = instructions[indexAt.get(pc)]
    if (!next) return false
    if (next.operation.kind === 'return') return true
    if (next.operation.kind === 'discard') return false
    const follow = (held) =>
      followExpression(this.raw, this.skips, pc, length, held).takesEarlier
    return follow(0) && !follow(1)
  }

  run() {
    const { instructions } = this.raw
    for (let at = 0; at < instructions.length; ) {
      const { operation } = instructions[at]
      const stores = operation.kind === 'assign' && operation.leaves === null
      const next = stores ? this.endOfReadBack(at) : at + 1
      this.starts.push(at)
      this.done.push(
        next === at + 1
          ? instructions[at]
          : {
              ...instructions[at],
              end: instructions[next - 1].end,
              operation: ASSIGN,
            },
      )
      at = next
    }
    return codeOf(this.done, this.raw.length)
  }
}

/**
 * The code with every assignment's read-back joined to it, or the same code where the interpreter has
 * an operation that assigns and leaves the value, so that no read after a store belongs to it.
 * `updatesReadBack` says that the compiler reads the target of an update again too.
 */
export function joinReadBacks(code, pool, operations, updatesReadBack) {
  const all = [...operations.values()].filter(Boolean)
  const leaves = all.some(
    ({ kind, leaves: left }) => kind === 'assign' && left === 'value',
  )
  if (leaves) return code
  const { prefix } = all.find(({ kind }) => kind === 'list-keys') ?? {}
  return new Joining(code, pool, { prefix, updatesReadBack }).run()
}
