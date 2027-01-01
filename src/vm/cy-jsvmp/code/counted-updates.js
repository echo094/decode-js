import { sameRun } from './same-run.js'

// Updates of the compiler that discards the value of every statement. It compiles `x++` as `x; x = 1 + x`,
// or, where the value may be used, as `t = x; x = 1 + x; t`, and `x--` alike with `1 - x`. What it writes
// for `++x` is also what it writes for `x = 1 + x`, so only the two with the read before are known.

/**
 * Whether the functions' code shows that compiler: a discard is the last thing a function does, or the last
 * before a jump. The others discard only between the parts of one expression. A program without such a
 * place shows nothing.
 */
export function discardsStatements(codes) {
  return codes.some(({ instructions }) =>
    instructions.some(({ operation }, index) => {
      const next = instructions[index + 1]
      return (
        operation.kind === 'discard' &&
        (!next || next.operation.kind === 'jump')
      )
    }),
  )
}

class Updates {
  constructor(instructions, pool) {
    this.instructions = instructions
    this.pool = pool
  }

  kind(index) {
    return this.instructions[index]?.operation.kind
  }

  run(from, length) {
    return from < 0 ? [] : this.instructions.slice(from, from + length)
  }

  // `target, 1, target, read, + or -, store`, the store at `index`: where it starts and the length of its
  // target, or null.
  stepAt(index) {
    const sum = this.instructions[index - 1]?.operation
    if (sum?.kind !== 'binary' || !['+', '-'].includes(sum.operator))
      return null
    if (this.kind(index - 2) !== 'read') return null
    for (let length = 2; index - 3 - 2 * length >= 0; length++) {
      const one = index - 3 - length
      const from = one - length
      if (
        this.kind(one) === 'constant' &&
        this.pool[this.instructions[one].operands[0]] === 1 &&
        sameRun(this.run(from, length), this.run(one + 1, length))
      )
        return { from, one, length }
    }
    return null
  }

  // Whether the instructions before `from` read the target and discard it.
  readsBefore({ from, length }) {
    return (
      this.kind(from - 1) === 'discard' &&
      this.kind(from - 2) === 'read' &&
      sameRun(this.run(from - 2 - length, length), this.run(from, length))
    )
  }

  // Whether they store it in a variable, which is the next thing read after the update.
  copiesBefore({ from, length }, after) {
    const store = from - 2
    const copy = store - length - 3
    return (
      this.kind(from - 1) === 'discard' &&
      this.kind(store) === 'assign' &&
      this.kind(store - 1) === 'read' &&
      sameRun(this.run(store - 1 - length, length), this.run(from, length)) &&
      this.kind(copy) === 'scope' &&
      this.kind(copy + 1) === 'constant' &&
      this.kind(after) === 'discard' &&
      this.kind(after + 3) === 'read' &&
      sameRun(this.run(copy, 2), this.run(after + 1, 2))
    )
  }

  // The instructions with each update's 1 after the read it is added to, as in every other addition.
  write() {
    const written = [...this.instructions]
    this.instructions.forEach((instruction, index) => {
      const { kind, leaves } = instruction.operation
      if (kind !== 'assign' || leaves !== 'value') return
      const step = this.stepAt(index)
      if (!step) return
      if (!this.readsBefore(step) && !this.copiesBefore(step, index + 1)) return
      const { one, length } = step
      const moved = [...this.run(one + 1, length + 1), this.instructions[one]]
      let { pc } = this.instructions[one]
      moved.forEach((each, n) => {
        const end = pc + each.end - each.pc
        written[one + n] = { ...each, pc, end }
        pc = end
      })
      const operation = { ...instruction.operation, update: true }
      written[index] = { ...instruction, operation }
    })
    return written
  }
}

/** The code with the stores of its known updates marked `update` and written as `x = x + 1`. */
export function markUpdates({ instructions, length }, pool) {
  const written = new Updates(instructions, pool).write()
  return {
    instructions: written,
    indexAt: new Map(written.map(({ pc }, index) => [pc, index])),
    length,
  }
}
