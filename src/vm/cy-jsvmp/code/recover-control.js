import { decline } from '../refusal/refusal.js'
import { followExpression } from './follow-expression.js'

// The statements of a function and the role of each jump. An operation says which statement it
// belongs to, and a jump without a condition is known by its place among those statements.

const target = ({ end, operands }) => end + operands[0]

// The compiler's plain jump and the update of a `for...in` counter, in numbers.
const JUMP = 2
const COUNTER_UPDATE = 3

/** The places of the jumps that end the consequent of an `if`: each just before a 192's target. */
export function skipsOf(instructions) {
  const forward = instructions.filter(
    (each) =>
      each.operation.kind === 'jump-if' &&
      each.operation.when &&
      target(each) > each.pc,
  )
  return new Set(forward.map((each) => target(each) - JUMP))
}

function readConditions({ instructions }) {
  const jumps = new Map()
  const loops = []
  for (const instruction of instructions) {
    const { pc, end, operation } = instruction
    const to = target(instruction)
    if (operation.kind === 'jump-keeping')
      jumps.set(pc, { role: 'logical', target: to })
    if (operation.kind !== 'jump-if') continue
    if (!operation.when) {
      jumps.set(pc, { role: 'loop-test', target: to })
      loops.push({ kind: 'while', pc, body: end, exit: to })
    } else if (to > pc) {
      jumps.set(pc, { role: 'if', target: to })
    } else {
      jumps.set(pc, { role: 'do-while', target: to })
      loops.push({ kind: 'do-while', pc, body: to, exit: end })
    }
  }
  return { jumps, loops, skips: skipsOf(instructions) }
}

// The body starts are the constants pushed last, one for each test; the last is the length of all
// bodies, for a value no test matches.
function readSwitch({ instructions, indexAt }, pool, { pc, end, operands }) {
  const index = indexAt.get(pc)
  const pushed = instructions.slice(Math.max(0, index - operands[0]), index)
  const lengths = pushed.map(({ operation, operands: [k] }) =>
    operation.kind === 'constant' ? pool[k] : null,
  )
  const starts = lengths.map((length) => end + length)
  const exit = starts.at(-1)
  if (
    lengths.length !== operands[0] ||
    !lengths.every((length) => Number.isSafeInteger(length) && length >= 0) ||
    !starts.every((start) => start <= exit && indexAt.has(start))
  )
    decline('unread-switch', `The switch at ${pc} does not give its bodies`)
  return { pc, starts, exit }
}

// Three ranges, each closed by its own end. A handler always stores its parameter, so one of only the
// end is a `try` without `catch`; an equally short finalizer is none.
function readTry({ instructions, indexAt }, { pc, end, operands }) {
  let start = end
  const [block, handler, finalizer] = operands.map((length) => {
    const range = { start, end: start + length }
    const last = instructions[indexAt.get(range.end - 1)]
    if (length < 1 || last?.operation.kind !== 'end-range')
      decline('unread-try', `The try at ${pc} has a range without its end`)
    start = range.end
    return range
  })
  const present = (range) => (range.end - range.start > 1 ? range : null)
  return {
    pc,
    block,
    handler: present(handler),
    finalizer: present(finalizer),
    exit: start,
  }
}

const holds = (loop, pc) => loop.body <= pc && pc < loop.exit

// Where the compiler's `continue` must go when it does not lead there: the update of a `for`, or the
// test of a `do...while`. What is there has to be that one expression, or nothing for a `for` without
// an update; null when it is not.
function meantContinue(code, skips, loop, instruction) {
  const to = target(instruction)
  const forLoop = loop.kind === 'while'
  const last = forLoop ? loop.exit - JUMP : loop.pc
  const update = to - loop.body - JUMP - 1
  const start = forLoop ? last - update : to + JUMP
  const { values } = followExpression(code, skips, start, last)
  return values === (forLoop && update === 0 ? 0 : 1) ? start : null
}

function isCounterUpdate({ instructions, indexAt }, pc) {
  const kind = (n) => instructions[indexAt.get(pc) + n]?.operation.kind
  return kind(0) === 'scope' && kind(1) === 'step'
}

// The role of a jump without a condition.
function placeJump(code, statements, instruction) {
  const { loops, switches, skips } = statements
  const { pc } = instruction
  const to = target(instruction)
  if (skips.has(pc)) return { role: 'if-skip', target: to }
  if (loops.some(({ exit }) => exit - JUMP === pc))
    return { role: 'back-edge', target: to }
  const around = loops.filter((loop) => holds(loop, pc))
  if (
    around.some(({ exit }) => exit === to) ||
    switches.some((s) => s.pc < pc && pc < s.exit && s.exit === to)
  )
    return { role: 'break', target: to }
  const inner = around.reduce(
    (best, loop) => (best && best.body >= loop.body ? best : loop),
    null,
  )
  if (inner?.kind === 'while') {
    const back = inner.exit - JUMP
    if (
      to === back ||
      (to === back - COUNTER_UPDATE && isCounterUpdate(code, to))
    )
      return { role: 'continue', target: to }
  }
  // Only a `continue` leads backward. Forward, a place that takes nothing from the stack is where a
  // statement starts, and going there is what the encoded program does. A `return` does not say
  // whether it waits for a value, so there a `continue` that fits comes first.
  const literal =
    to > pc &&
    code.indexAt.has(to) &&
    !followExpression(code, skips, to, code.length).takesEarlier
  const there = code.instructions[code.indexAt.get(to)]?.operation.kind
  if (literal && there !== 'return') return { role: 'jump', target: to }
  const meant = inner && meantContinue(code, skips, inner, instruction)
  if (meant) return { role: 'continue', target: meant }
  if (!literal)
    decline('unplaced-jump', `The jump at ${pc} leads to ${to}, no known place`)
  return { role: 'jump', target: to }
}

function checkPlaces({ indexAt }, { jumps, loops }) {
  for (const [pc, { target: to }] of jumps)
    if (!indexAt.has(to))
      decline('unplaced-jump', `The jump at ${pc} leads into an instruction`)
  for (const { kind, pc, exit } of loops) {
    if (kind !== 'while') continue
    const back = jumps.get(exit - JUMP)
    if (back?.role !== 'back-edge' || back.target > pc)
      decline('unplaced-jump', `The loop at ${pc} does not lead back`)
  }
  for (const [pc, { role, target: to }] of jumps)
    if (role === 'if' && jumps.get(to - JUMP)?.role !== 'if-skip')
      decline('unplaced-jump', `The if at ${pc} has no end of its else arm`)
}

/**
 * The statements of one function's code and where each jump leads:
 * `{ jumps, loops, switches, tries }`. `jumps` maps the place of every jump to `{ role, target }`,
 * the target being where the source leads. A loop is `{ kind, pc, body, exit }`, `pc` being the jump
 * its test decides; a switch `{ pc, starts, exit }`; a try `{ pc, block, handler, finalizer, exit }`,
 * a part that is absent being null. The end of the code counts as a place.
 */
export function recoverControl(code, pool) {
  const places = new Map(code.indexAt).set(
    code.length,
    code.instructions.length,
  )
  const whole = { ...code, indexAt: places }
  const conditions = readConditions(code)
  const of = (kind) =>
    code.instructions.filter(({ operation }) => operation.kind === kind)
  const switches = of('select-case').map((at) => readSwitch(whole, pool, at))
  const tries = of('try').map((at) => readTry(whole, at))
  const statements = { ...conditions, switches }
  const { jumps, loops } = conditions
  for (const instruction of of('jump'))
    jumps.set(instruction.pc, placeJump(whole, statements, instruction))
  checkPlaces(whole, conditions)
  return { jumps, loops, switches, tries }
}
