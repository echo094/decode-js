import { decline } from '../refusal/refusal.js'
import { followExpression } from './follow-expression.js'
import { skipsOf } from './recover-control.js'
import { sameRun } from './same-run.js'

// A function in the shared array is called, takes its parameters and returns by operations of its own.
// Here the code of every function is put into the form of the others: closures, parameters,
// `call n` and `return`. Calls run as tasks are written as the calls of the encoder's three functions that
// they are in the source; the code does not hold those names.

const RUN_TASKS = 'cbb_prg'
const STOP_SWITCHING = 'cbb_prgnx'
const RESUME_SWITCHING = 'cbb_prgunx'

// The operations no later stage knows.
const SHARED_KINDS = new Set([
  'save-caller',
  'enter-shared',
  'drop-arguments',
  'restore-caller',
  'take-parameter',
  'collect-arguments',
  'add-task',
  'enter-tasks',
  'set-switching',
])

const refuse = (message) => decline('shared-code', message)

const markerOf = (operations, kind) =>
  [...operations.values()].find((operation) => operation?.kind === kind)?.marker

const withInstructions = (instructions, length) => ({
  instructions,
  indexAt: new Map(instructions.map(({ pc }, index) => [pc, index])),
  length,
})

// The instructions without the constants that push a marker. The next one starts where the marker did,
// so a jump to a statement that starts with a marker still finds it.
class Written {
  constructor() {
    this.instructions = []
    this.from = null
  }

  push(instruction) {
    const pc = this.from ?? instruction.pc
    this.from = null
    this.instructions.push({ ...instruction, pc })
  }

  skip({ pc }) {
    this.from = this.from ?? pc
    return this.from
  }
}

// Parameters are taken last to first, each by the scope, its name and the operation that stores it, after
// the code of its default. The others are named first to last, after their defaults, and taken together.
function restoreParameters(instructions) {
  const start =
    instructions.findIndex(({ operation }) => operation.kind !== 'constant') + 1
  const last = instructions.findLastIndex(
    ({ operation }) => operation.kind === 'take-parameter',
  )
  if (last < 0) return instructions
  const parameters = []
  let from = start
  for (let at = start; at <= last; at++) {
    if (instructions[at].operation.kind !== 'take-parameter') continue
    const [scope, name] = instructions.slice(at - 2, at)
    if (scope.operation.kind !== 'scope' || name.operation.kind !== 'constant')
      refuse(`The parameter at ${scope.pc} has no name`)
    const byDefault = instructions.slice(from, at - 2)
    parameters.unshift([...byDefault, { ...name, pc: scope.pc }])
    from = at + 1
  }
  const bind = { kind: 'bind-arguments', operands: 0 }
  return [
    ...instructions.slice(0, start),
    ...parameters.flat(),
    { ...instructions[last], operation: bind },
    ...instructions.slice(last + 1),
  ]
}

class SharedCalls {
  constructor(code, pool, operations) {
    this.code = code
    this.pool = pool
    this.nested = markerOf(operations, 'create-closures')
    this.call = markerOf(operations, 'drop-arguments')
    this.written = new Written()
    this.task = markerOf(operations, 'collect-arguments')
    // Where the arguments of each call being read start.
    this.open = []
    // The tasks being read, and how many are complete of the list being read.
    this.openTasks = []
    this.tasks = 0
  }

  pushes(instruction, marker) {
    return (
      marker !== undefined &&
      instruction.operation.kind === 'constant' &&
      this.pool[instruction.operands[0]] === marker
    )
  }

  // The number of values the written code leaves from `from` to `pc`, or null within an expression.
  valuesAt(from, pc) {
    const { instructions } = this.written
    const so = withInstructions(instructions, this.code.length)
    return followExpression(so, skipsOf(instructions), from, pc).values
  }

  // A task starts with its function, the function again for its place, and a marker.
  openTask(instruction) {
    const { written, pool, openTasks } = this
    const start = written.instructions.length - 8
    const run = written.instructions.slice(-8)
    const callee = run.slice(0, 3)
    const kinds = run.map(({ operation }) => operation.kind).join(' ')
    const named = 'scope constant read'
    if (
      kinds !== `${named} ${named} constant read` ||
      !sameRun(callee, run.slice(3, 6)) ||
      typeof pool[run[6].operands[0]] !== 'string'
    )
      refuse(`The task at ${instruction.pc} names no function`)
    written.instructions.length = start
    openTasks.push({ callee, start, place: run[0].pc, tasks: this.tasks })
    this.tasks = 0
  }

  // The arguments a task was given, each a run of instructions, in the order of the source: the code
  // has the last one first. One starts at the last place the values before it are all there are, but not
  // just after a discard, which stands between the parts of one expression.
  splitArguments(start, pc) {
    const { instructions } = this.written
    if (start === instructions.length) return []
    const from = instructions[start].pc
    const total = this.valuesAt(from, pc)
    if (total === null)
      refuse(`The arguments of the task at ${pc} are not whole`)
    const parts = []
    let end = instructions.length
    for (let count = total - 1; count >= 0; count--) {
      let at = count === 0 ? start : end - 1
      while (
        at > start &&
        (instructions[at - 1].operation.kind === 'discard' ||
          this.valuesAt(from, instructions[at].pc) !== count)
      )
        at--
      if (at === start && count > 0)
        refuse(`The arguments of the task at ${pc} are not whole`)
      parts.push(instructions.slice(at, end))
      end = at
    }
    return parts
  }

  // Writes a task as the call it is in the source. Its instructions get places inside the span the task
  // had, which is longer; one moved as a whole keeps its jumps.
  closeTask({ pc }, { end }) {
    const { written } = this
    const task = this.openTasks.pop()
    if (!task) refuse(`The task at ${pc} has no marker`)
    const parts = this.splitArguments(task.start, pc)
    written.instructions.length = task.start
    let { place } = task
    for (const instruction of [...parts, task.callee].flat()) {
      const length = instruction.end - instruction.pc
      written.push({ ...instruction, pc: place, end: place + length })
      place += length
    }
    const operation = { kind: 'call', operands: 1 }
    written.push({ pc: place, end, operation, operands: [parts.length] })
    this.tasks = task.tasks + 1
  }

  // How many arguments are between the marker and the callee before `pc`.
  countArguments(pc) {
    const from = this.open.pop()
    if (from === undefined) refuse(`The call at ${pc} has no marker`)
    const values = this.valuesAt(from, pc)
    if (!values) refuse(`The arguments of the call at ${pc} are not whole`)
    return values - 1
  }

  // Writes what starts at `index` and returns how many instructions it is.
  step(index) {
    const { written } = this
    const [instruction, next] = this.code.instructions.slice(index, index + 2)
    const { pc, operation } = instruction
    const pairWith = (kind) => {
      if (next?.operation.kind !== kind)
        refuse(`The operation at ${pc} stands alone`)
    }
    const write = (operation, operands, { end }) =>
      written.push({
        pc,
        end,
        operation: { ...operation, operands: operands.length },
        operands,
      })
    if (this.pushes(instruction, this.call)) {
      this.open.push(written.skip(instruction))
      return 1
    }
    if (this.pushes(instruction, this.task)) {
      this.openTask(instruction)
      return 1
    }
    switch (operation.kind) {
      case 'save-caller':
        if (next?.operation.kind === 'enter-tasks') {
          write({ kind: 'call-global', name: RUN_TASKS }, [this.tasks], next)
          this.tasks = 0
          return 2
        }
        pairWith('enter-shared')
        write({ kind: 'call' }, [this.countArguments(pc)], next)
        return 2
      case 'drop-arguments':
        pairWith('restore-caller')
        write({ kind: 'return' }, [], next)
        return 2
      case 'collect-arguments':
        pairWith('add-task')
        this.closeTask(instruction, next)
        return 2
      case 'set-switching': {
        const name = operation.on ? RESUME_SWITCHING : STOP_SWITCHING
        write({ kind: 'call-global', name }, [0], instruction)
        return 1
      }
      default:
        written.push(instruction)
        return 1
    }
  }

  run(isShared) {
    const { instructions, length } = this.code
    // The marker the closures are created down to is the first thing there is.
    const marked = isShared && this.pushes(instructions[0], this.nested)
    if (isShared && !marked) refuse('A function does not start with its marker')
    if (marked) this.written.skip(instructions[0])
    for (let index = marked ? 1 : 0; index < instructions.length; )
      index += this.step(index)
    if (this.open.length + this.openTasks.length + this.tasks > 0)
      refuse('A marker has no call')
    const { instructions: calls } = this.written
    const all = isShared ? restoreParameters(calls) : calls
    const left = all.find(({ operation }) => SHARED_KINDS.has(operation.kind))
    if (left) refuse(`The operation at ${left.pc} stands alone`)
    return withInstructions(all, length)
  }
}

/** A function's code with the calls, parameters and returns of the shared form in the ordinary one. */
export function restoreSharedCalls(code, { shared }, pool, operations) {
  const uses = code.instructions.some(({ operation }) =>
    SHARED_KINDS.has(operation.kind),
  )
  if (!shared && !uses) return code
  return new SharedCalls(code, pool, operations).run(shared)
}
