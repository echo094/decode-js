import { FunctionCode } from './function-code.js'
import { lowerValue } from './lower-values.js'
import {
  lowerCall,
  lowerClosures,
  lowerGlobalCall,
  lowerParameters,
} from './lower-calls.js'
import {
  closeConditions,
  lowerElseEnd,
  lowerIf,
  lowerLogical,
} from './lower-conditions.js'
import { lowerSwitch } from './lower-switch.js'
import { findEnumerations, lowerEnumeration } from './lower-for-in.js'
import {
  lowerCaught,
  lowerExit,
  lowerRangeEnd,
  lowerTry,
  protectedRanges,
} from './lower-try.js'

// Every place control reaches other than from the instruction before it.
function placesReached({ jumps, loops, switches, tries }) {
  return new Set([
    ...[...jumps.values()].map(({ target }) => target),
    ...loops.map(({ exit }) => exit),
    ...switches.flatMap(({ starts }) => starts),
    ...tries.flatMap(({ handler, finalizer, exit }) =>
      [handler?.start, finalizer?.start, exit].filter((pc) => pc !== undefined),
    ),
  ])
}

// Where a loop goes round or ends. Values left over there differ from pass to pass.
function loopPlaces({ loops, jumps }) {
  return new Set(
    loops.flatMap(({ kind, body, exit }) => [
      kind === 'while' ? jumps.get(exit - 2).target : body,
      exit,
    ]),
  )
}

function lowerConditionalJump(lowering, instruction, target) {
  const { code } = lowering
  const { pc, end, operation } = instruction
  if (operation.kind === 'jump-keeping')
    return lowerLogical(lowering, instruction, target)
  const condition = code.pop()
  if (operation.when && target > pc) {
    lowerIf(lowering, condition, target, target - 2)
    return code.arrive(target)
  }
  // A loop's test leaves it when it fails; a `do...while` then goes round.
  const exit = operation.when ? end : target
  code.emit({
    kind: 'branch',
    condition: condition.register,
    when: 'false',
    target: code.labelAt(exit),
  })
  if (operation.when) code.emit({ kind: 'jump', target: code.labelAt(target) })
  return code.arrive(exit)
}

function lowerJump(lowering, { pc }) {
  const { code, control } = lowering
  const { role, target } = control.jumps.get(pc)
  if (role === 'if-skip') lowerElseEnd(lowering, { pc }, target)
  else {
    lowerExit(lowering, pc, target)
    code.arrive(target)
  }
  code.stop()
}

function lowerReturn(lowering, { pc }) {
  const { code } = lowering
  const value = code.returned() ?? code.pushValue({ kind: 'undefined' })
  lowerExit(lowering, pc, null, value.register)
  code.stop()
}

// Whether a function without a `return` is `function (v) { this.v = v }` and no arrow function.
const setsThis = ({ instructions }) =>
  instructions.at(-1)?.operation.kind === 'assign' &&
  instructions.some(({ operation }) => operation.kind === 'this')

// A function that ends without a `return`. An arrow function whose body is an expression is compiled
// so, and the encoded program gives the value; any other body gives nothing in the source, nor does a
// declaration. A constructor of one assignment must not return the object it assigns.
function lowerEnd({ code, scope, bodyStart, instructions }) {
  const [value] = code.stack
  const returns =
    !scope.declaration &&
    code.stack.length === 1 &&
    code.settled === 0 &&
    value.start === bodyStart &&
    !setsThis(instructions)
  const { register } = returns ? value : code.pushValue({ kind: 'undefined' })
  code.emit({ kind: 'return', source: register })
}

const CONTROL = {
  'create-closures': lowerClosures,
  'bind-arguments': lowerParameters,
  call: lowerCall,
  construct: lowerCall,
  'call-global': lowerGlobalCall,
  'select-case': lowerSwitch,
  try: lowerTry,
  'end-range': lowerRangeEnd,
  'assign-caught': lowerCaught,
  jump: lowerJump,
  return: lowerReturn,
  throw({ code }) {
    code.emit({ kind: 'throw', source: code.pop().register })
    code.stop()
  },
}

function lowerInstruction(lowering, instruction) {
  const { control, enumerations } = lowering
  const { pc, operation } = instruction
  if (enumerations.has(pc))
    return lowerEnumeration(lowering, enumerations.get(pc))
  if (lowerValue(lowering, instruction)) return undefined
  if (['jump-if', 'jump-keeping'].includes(operation.kind))
    return lowerConditionalJump(
      lowering,
      instruction,
      control.jumps.get(pc).target,
    )
  return CONTROL[operation.kind](lowering, instruction)
}

/**
 * One function's code for the switch model, its registers and places not yet numbered:
 * `{ items, parameters }`, an item `{ label }` or `{ operation }`. `context` holds the
 * function's `scope`, `control` and `instructions`, and the program's `pool`, `scopes` and
 * `updates`.
 */
export function lowerFunction(context) {
  const { instructions, control, pool } = context
  const code = new FunctionCode()
  const lowering = {
    ...context,
    code,
    parameters: [],
    ranges: protectedRanges(control),
    // The tests of the `if`s being read, by the jump that ends their else arm, and the conditions
    // whose arms are being read, by where they end.
    ifs: new Map(),
    closing: new Map(),
    enumerations: findEnumerations(instructions, control, pool),
  }
  const places = placesReached(control)
  const loops = loopPlaces(control)
  code.place(context.scope.entry)
  const reach = (pc) => {
    if (!places.has(pc)) return
    closeConditions(lowering, pc)
    code.meet(pc)
    code.place(code.labelAt(pc))
  }
  for (const instruction of instructions.instructions) {
    reach(instruction.pc)
    if (loops.has(instruction.pc)) code.settle()
    lowerInstruction(lowering, instruction)
  }
  reach(instructions.length)
  lowerEnd(lowering)
  return { items: code.items, parameters: lowering.parameters }
}
