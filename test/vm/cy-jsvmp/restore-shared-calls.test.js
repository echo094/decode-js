// Putting the calls, parameters and returns of functions in the shared array into the form of the others:
// short pieces of code written by hand, numbered as the plain interpreter numbers them.
import { beforeAll, describe, expect, test } from 'vitest'
import { findInterpreter } from '../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { readCode } from '../../../src/vm/cy-jsvmp/code/read-code.js'
import { restoreSharedCalls } from '../../../src/vm/cy-jsvmp/code/restore-shared-calls.js'
import { encodedCell, makeCell } from './support/cells.js'
import { parseScript } from './support/variants.js'

let operations
beforeAll(async () => {
  const encoded = await encodedCell(makeCell('shared-functions', 'main_pro'))
  operations = readHandlers(findInterpreter(parseScript(encoded)))
})

const pool = ['cbbiyhh.online', 'cbbiyhh_dgggg_opopop', 'f', 'a', 'b', 7, 'cbb_isokk_yhh_very_p', 'fg']
const [START, CALL, F, A, B, SEVEN, TASK, PLACE] = pool.map((value, index) => [10, index])
const read = (name) => [23, ...name, 181]
const enter = [1812, 1813]
const leave = [1814, 1816]

const restored = (shared, ...parts) => {
  const code = readCode({ key: 'f', code: parts.flat() }, operations)
  return restoreSharedCalls(code, { shared }, pool, operations)
}
// Each instruction as its kind and operands.
const written = (shared, ...parts) =>
  restored(shared, ...parts).instructions.map(({ operation, operands }) =>
    [operation.kind, ...operands].join(' '),
  )
const refusal = (...parts) => {
  try {
    restored(...parts)
  } catch (error) {
    return error.code
  }
  return null
}

describe('a call', () => {
  test('counts its arguments, those of a call among them once', () => {
    const inner = [CALL, SEVEN, SEVEN, read(F), enter].flat()
    expect(written(false, CALL, inner, SEVEN, read(F), enter)).toEqual([
      ...['constant 5', 'constant 5', 'scope', 'constant 2', 'read', 'call 2'],
      ...['constant 5', 'scope', 'constant 2', 'read', 'call 2'],
    ])
    expect(written(false, CALL, read(F), enter).at(-1)).toBe('call 0')
  })
  test('counts a condition as one argument', () => {
    // f(7 ? 7 : 7)
    const condition = [SEVEN, 192, 4, SEVEN, 190, 2, SEVEN].flat()
    expect(written(false, CALL, condition, read(F), enter).at(-1)).toBe('call 1')
  })
  test('starts where its marker did', () => {
    const { instructions, indexAt } = restored(false, 47, 1810, CALL, SEVEN, read(F), enter)
    expect(instructions[indexAt.get(2)].operands).toEqual([5])
    expect(instructions.at(-1)).toMatchObject({ pc: 10, end: 12 })
  })
  test('without its marker, its other half or a call for the marker is refused', () => {
    expect(refusal(false, read(F), enter)).toBe('shared-code')
    expect(refusal(false, CALL, read(F), 1812)).toBe('shared-code')
    expect(refusal(false, CALL, CALL, read(F), enter)).toBe('shared-code')
  })
})

describe('a function', () => {
  const take = (name) => [23, ...name, 1815]

  test('names its parameters first to last, each after its default', () => {
    const byDefault = [23, ...B, ...SEVEN, 292]
    expect(written(true, START, F, 1, byDefault, take(B), take(A), read(A), leave)).toEqual([
      ...['constant 2', 'create-closures', 'constant 3'],
      ...['scope', 'constant 4', 'constant 5', 'assign', 'constant 4', 'bind-arguments'],
      ...['scope', 'constant 3', 'read', 'return'],
    ])
  })
  test('without parameters takes none', () => {
    expect(written(true, START, 1, 47, leave)).toEqual(['create-closures', 'this', 'return'])
  })
  test('that does not start with its marker is refused', () => {
    expect(refusal(true, 1, 47, leave)).toBe('shared-code')
  })
})

describe('tasks', () => {
  const run = [1812, 1819]
  const task = (name, ...values) =>
    [read(name), read(name), PLACE, 181, TASK, ...values, 1818, 1817].flat()

  test('are the arguments of one call, each a call', () => {
    expect(written(false, task(F), task(A, SEVEN), run)).toEqual([
      ...['scope', 'constant 2', 'read', 'call 0'],
      ...['constant 5', 'scope', 'constant 3', 'read', 'call 1'],
      'call-global 2',
    ])
  })
  test('have their arguments in the order of the source, each moved as a whole', () => {
    // f(7 + a, 7 ? a : b)
    const sum = [SEVEN, read(A), 20].flat()
    const condition = [SEVEN, 192, 6, read(B), 190, 4, read(A)].flat()
    const code = restored(false, task(F, condition, sum), run)
    const kinds = code.instructions.map(({ operation }) => operation.kind)
    expect(kinds.slice(0, 7)).toEqual([
      ...['constant', 'scope', 'constant', 'read', 'binary'],
      ...['constant', 'jump-if'],
    ])
    for (const { end, operation, operands } of code.instructions)
      if (operation.kind.startsWith('jump')) expect(code.indexAt.has(end + operands[0])).toBe(true)
    const places = code.instructions.map(({ pc }) => pc)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(new Set(places).size).toBe(places.length)
  })
  test('keep what a discard ends with what follows it', () => {
    // f(a, (b, 7)): the last argument is first in the code.
    const sequence = [read(B), 1810, SEVEN].flat()
    expect(written(false, task(F, read(A), sequence), run).slice(0, 5)).toEqual([
      ...['scope', 'constant 4', 'read', 'discard', 'constant 5'],
    ])
  })
  test('switching is a call of its own', () => {
    const { instructions } = restored(false, 1820, 1821)
    expect(instructions.map(({ operation }) => operation.name)).toEqual(['cbb_prgnx', 'cbb_prgunx'])
  })
  test('that are not whole are refused', () => {
    expect(refusal(false, task(F))).toBe('shared-code')
    expect(refusal(false, read(F), read(A), PLACE, 181, TASK, 1818, 1817, run)).toBe('shared-code')
    expect(refusal(false, task(F).slice(0, -1), run)).toBe('shared-code')
    expect(refusal(false, 1818, 1817, run)).toBe('shared-code')
  })
})

test('an operation of the shared form in a place it does not have is refused', () => {
  for (const number of [1812, 1813, 1814, 1815, 1816, 1817, 1818, 1819])
    expect(refusal(false, 47, number)).toBe('shared-code')
})

test('code that uses none of it is left alone', () => {
  const code = readCode({ key: 'f', code: [1, ...SEVEN, -1] }, operations)
  expect(restoreSharedCalls(code, { shared: false }, pool, operations)).toBe(code)
})
