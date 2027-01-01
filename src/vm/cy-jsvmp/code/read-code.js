import { decline } from '../refusal/refusal.js'

// The number the compiler writes for `return`. It has no handler: the interpreter's default case
// returns the value on top of the stack.
const RETURN = -1
const RETURN_OPERATION = { kind: 'return', operands: 0 }

const operationOf = (number, operations) =>
  number === RETURN && !operations.has(number)
    ? RETURN_OPERATION
    : operations.get(number)

// The places of the numbers that end a protected range: the last of each of a `try`'s three.
function rangeEnds(instructions) {
  const ends = new Set()
  for (const { end, operation, operands } of instructions) {
    if (operation.kind !== 'try') continue
    let at = end
    for (const length of operands) ends.add((at += length) - 1)
  }
  return ends
}

// One edition writes `return` as the number that ends a range. It ends one only at the end of one.
function markReturns(instructions) {
  const ends = rangeEnds(instructions)
  for (const instruction of instructions)
    if (instruction.operation.kind === 'end-range' && !ends.has(instruction.pc))
      instruction.operation = RETURN_OPERATION
}

/**
 * A function's code as instructions, read straight from its first number to its last:
 * `{ instructions, indexAt, length }`, each instruction `{ pc, end, operation, operands }`. The
 * compiler puts nothing between instructions, so where jumps lead plays no part.
 */
export function readCode({ key, code }, operations) {
  const instructions = []
  const indexAt = new Map()
  for (let pc = 0; pc < code.length; pc = instructions.at(-1).end) {
    const operation = operationOf(code[pc], operations)
    if (!operation)
      decline(
        'unknown-operation',
        `Function ${key} uses number ${code[pc]} at ${pc}, whose operation is not known`,
      )
    const end = pc + 1 + operation.operands
    if (end > code.length)
      decline('unknown-operation', `Function ${key} ends inside an instruction`)
    indexAt.set(pc, instructions.length)
    const operands = code.slice(pc + 1, end)
    instructions.push({ pc, end, operation, operands })
  }
  markReturns(instructions)
  return { instructions, indexAt, length: code.length }
}
