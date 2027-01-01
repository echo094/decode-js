// Following the values of an expression, to tell a place where a statement starts from one inside an
// expression.

const fixed = {
  constant: [0, 1],
  integer: [0, 1],
  regexp: [0, 1],
  scope: [0, 1],
  this: [0, 1],
  object: [0, 1],
  array: [0, 1],
  discard: [1, 0],
  read: [2, 1],
  delete: [2, 1],
  append: [2, 1],
  'set-own': [2, 0],
  step: [1, 0],
  'assign-caught': [2, 0],
  binary: [2, 1],
  unary: [1, 1],
  'jump-if': [1, 0],
  // The value kept for the jump is the right side's place on the other path.
  'jump-keeping': [1, 0],
  throw: [1, 0],
  'list-keys': [1, 0],
}

// `++x` on a name reads x, adds or subtracts 1 and stores x, and leaves nothing at run time. In the
// source it is an expression, so it is counted as leaving its value. `index` is the store's.
export function isNameUpdate(instructions, index) {
  const back = (n) => instructions[index - n]
  return (
    back(0).operation.kind === 'set-own' &&
    back(1)?.operation.kind === 'scope' &&
    back(2)?.operation.kind === 'binary' &&
    ['+', '-'].includes(back(2).operation.operator) &&
    back(3)?.operation.kind === 'constant' &&
    back(4)?.operation.kind === 'read' &&
    back(5)?.operation.kind === 'constant' &&
    back(5).operands[0] === back(0).operands[0] &&
    back(6)?.operation.kind === 'scope'
  )
}

// How many values an instruction takes and leaves, every expression leaving one. A `return` takes one
// only if there is one, so it is counted as taking none.
function stackEffect(instructions, index) {
  const { operation, operands } = instructions[index]
  switch (operation.kind) {
    case 'assign':
      return [3, 1]
    case 'call':
    case 'construct':
      return [operands[0] + 1, 1]
    case 'call-global':
      return [operands[0], 1]
    case 'select-case':
      return [2 * operands[0] + 1, 0]
    case 'set-own':
      return [2, isNameUpdate(instructions, index) ? 1 : 0]
    default:
      return fixed[operation.kind] ?? [0, 0]
  }
}

const target = ({ end, operands }) => end + operands[0]

// Where an instruction of an expression leads, as [place, further values there]; null where only a
// statement goes on.
function successors(instruction, skips) {
  const { kind } = instruction.operation
  const next = [instruction.end, 0]
  if (kind === 'jump')
    return skips.has(instruction.pc) ? [[target(instruction), 0]] : null
  if (kind === 'jump-keeping') return [next, [target(instruction), 1]]
  if (kind === 'jump-if')
    return instruction.operation.when && target(instruction) > instruction.pc
      ? [next, [target(instruction), 0]]
      : null
  const ends = ['return', 'throw', 'select-case', 'try', 'end-range']
  return ends.includes(kind) ? null : [next]
}

/**
 * What happens from `from`, starting with `held` values on the stack, up to `to` or to where only
 * statements go on: `{ takesEarlier, values }`. `takesEarlier` says that an instruction takes a value
 * pushed before those, so `from` is inside an expression. `values` is the number of values at `to`,
 * or null when some path does not arrive there or `from` is inside an instruction. `skips` holds the
 * places of the jumps that end the else arm of an `if`. The jumps of an expression all lead forward,
 * so one pass in order sees every path; where two meet, the smaller number of values counts.
 */
export function followExpression(code, skips, from, to, held = 0) {
  const { instructions, indexAt } = code
  const depths = new Map([[from, held]])
  let whole = true
  for (let i = indexAt.get(from); i < instructions.length; i++) {
    const { pc } = instructions[i]
    if (pc >= to) break
    if (!depths.has(pc)) continue
    const [takes, leaves] = stackEffect(instructions, i)
    const depth = depths.get(pc) - takes
    if (depth < 0) return { takesEarlier: true, values: null }
    const next = successors(instructions[i], skips)
    if (!next) whole = false
    for (const [place, more] of next ?? []) {
      const there = depth + leaves + more
      depths.set(place, Math.min(there, depths.get(place) ?? there))
      if (place > to) whole = false
    }
  }
  return {
    takesEarlier: false,
    values: whole ? (depths.get(to) ?? null) : null,
  }
}
