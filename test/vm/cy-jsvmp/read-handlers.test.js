// Reading what each number does from the handler the input holds for it. The expected table is the
// encoder's instruction set as its interpreter's source numbers it, written here by hand.
import { describe, expect, test } from 'vitest'
import { findInterpreter } from '../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { encodedCell, makeCell } from './support/cells.js'
import { parseScript, renamed } from './support/variants.js'

const read = (source) => readHandlers(findInterpreter(parseScript(source)))
const cell = () => encodedCell(makeCell('functions', 'main_pro'))

const binary = (numbers) =>
  Object.fromEntries(
    Object.entries(numbers).map(([number, operator]) => [
      number,
      { kind: 'binary', operator, operands: 0 },
    ]),
  )
const unary = (numbers) =>
  Object.fromEntries(
    Object.entries(numbers).map(([number, operator]) => [
      number,
      { kind: 'unary', operator, operands: 0 },
    ]),
  )

const expected = {
  1: { kind: 'create-closures', marker: 'cbbiyhh.online', operands: 0 },
  2: { kind: 'bind-arguments', operands: 0 },
  8: { kind: 'regexp', operands: 2 },
  10: { kind: 'constant', operands: 1 },
  11: { kind: 'integer', operands: 1 },
  22: { kind: 'set-own', operands: 1 },
  23: { kind: 'scope', operands: 0 },
  25: { kind: 'jump-if', when: false, operands: 1 },
  26: { kind: 'step', operator: '+', operands: 1 },
  40: { kind: 'append', operands: 0 },
  45: { kind: 'assign', leaves: 'object', operands: 0 },
  46: { kind: 'construct', operands: 1 },
  47: { kind: 'this', operands: 0 },
  48: { kind: 'select-case', operands: 1 },
  51: { kind: 'jump-keeping', when: false, operands: 1 },
  52: { kind: 'step', operator: '-', operands: 1 },
  55: { kind: 'delete', operands: 0 },
  57: { kind: 'list-keys', prefix: 'for_in_xh_cbb_list', operands: 1 },
  58: { kind: 'throw', operands: 0 },
  90: { kind: 'assign', leaves: null, operands: 0 },
  104: { kind: 'object', operands: 0 },
  105: { kind: 'array', operands: 0 },
  150: { kind: 'call', operands: 1 },
  181: { kind: 'read', operands: 0 },
  190: { kind: 'jump', operands: 1 },
  192: { kind: 'jump-if', when: true, operands: 1 },
  194: { kind: 'debugger', operands: 0 },
  195: { kind: 'try', register: 'a7', operands: 3 },
  197: { kind: 'assign-caught', register: 'a7', operands: 0 },
  200: { kind: 'end-range', operands: 0 },
  252: { kind: 'jump-keeping', when: true, operands: 1 },
  290: { kind: 'assign', leaves: null, operands: 0 },
  292: { kind: 'assign', leaves: 'value', operands: 0 },
  1810: { kind: 'discard', operands: 0 },
  1812: { kind: 'save-caller', operands: 0 },
  1813: { kind: 'enter-shared', operands: 0 },
  1814: { kind: 'drop-arguments', marker: 'cbbiyhh_dgggg_opopop', operands: 0 },
  1815: { kind: 'take-parameter', operands: 0 },
  1816: { kind: 'restore-caller', operands: 0 },
  1817: { kind: 'add-task', operands: 0 },
  1818: { kind: 'collect-arguments', marker: 'cbb_isokk_yhh_very_p', operands: 0 },
  1819: { kind: 'enter-tasks', operands: 0 },
  1820: { kind: 'set-switching', on: false, operands: 0 },
  1821: { kind: 'set-switching', on: true, operands: 0 },
  ...binary({ 19: '-', 20: '+', 24: '<', 27: '*', 28: '%', 29: '^', 30: '/' }),
  ...binary({ 31: '<<', 32: '|', 33: '>>', 34: '>>>', 35: '&', 36: '<=' }),
  ...binary({ 37: '>=', 38: '>', 39: '==', 53: '===', 54: '!==', 240: '<' }),
  ...binary({ 291: '-', 550: '!=', 551: 'in', 1811: 'instanceof' }),
  ...binary({ 2777: '**' }),
  ...unary({ 44: '~', 49: 'typeof', 50: '-', 56: 'void', 60: '!' }),
}
const table = new Map(
  Object.entries(expected).map(([number, row]) => [Number(number), row]),
)

const sorted = (operations) =>
  [...operations].sort(([left], [right]) => left - right)

test('every number of the plain interpreter', async () => {
  expect(sorted(read(await cell()))).toEqual(sorted(table))
})

test('the same operations from a renamed interpreter', async () => {
  // Only the caught exception's register is a name of the input's.
  const nameless = (operations) =>
    sorted(operations).map(([number, row]) => [
      number,
      row && { ...row, register: undefined },
    ])
  const operations = read(renamed(await cell()))
  expect(nameless(operations)).toEqual(nameless(table))
  expect(operations.get(197).register).toBe(operations.get(195).register)
})

describe('a handler changed in the input', () => {
  // The interpreter with one piece of one handler's text replaced.
  const changed = async (number, from, to) => {
    const encoded = await cell()
    const start = encoded.indexOf(`case ${number}:`)
    const end = encoded.indexOf('\n            case ', start + 1)
    const handler = encoded.slice(start, end)
    expect(handler.split(from)).toHaveLength(2)
    return read(
      encoded.slice(0, start) + handler.replace(from, to) + encoded.slice(end),
    )
  }
  const operation = async (number, from, to) =>
    (await changed(number, from, to)).get(number)

  test('another number for the same handler', async () => {
    const operations = await changed(20, 'case 20:', 'case 77777:')
    expect(operations.get(77777)).toEqual(expected[20])
    expect(operations.has(20)).toBe(false)
  })
  test('the same effect written otherwise', async () => {
    const spelling = 'let q = a2; duei.push(q + a1)'
    const written = await operation(
      20,
      /a1 = a2 \+ a1;\s*duei\.push\(a1\)/,
      spelling,
    )
    expect(written).toEqual(expected[20])
  })
  test('another operator is that operator', async () => {
    const minus = await operation(20, 'a2 + a1', 'a2 - a1')
    expect(minus).toEqual(expected[19])
  })
  test('an effect no operation has is not read', async () => {
    expect(await operation(19, 'a2 - a1', 'a1 - a2')).toBe(null)
    expect(await operation(22, '= a3', '= a2')).toBe(null)
    expect(await operation(292, 'a3[a2] = a1', 'a3[a1] = a2')).toBe(null)
  })
  test('a write to the interpreter state is no scratch write', async () => {
    const jumps = 'a1 = duei.pop(); start = a1'
    expect(await operation(1810, 'a1 = duei.pop()', jumps)).toBe(null)
  })
  test('a handler that does the work of two operations', async () => {
    const both = 'duei.push(a4); new a3(...args)'
    expect(await operation(150, 'duei.push(a4)', both)).toBe(null)
  })
  test('a loop without a block, as a minifier writes it', async () => {
    const loop = /while \(1\) \{[^}]*\}\s*\}/
    const short = 'while ((a1 = duei.pop()) !== "cbbiyhh_dgggg_opopop");'
    expect(await operation(1814, loop, short)).toBe(null)
  })
  test('a caught exception stored from another register', async () => {
    expect(await operation(197, 'a7', 'a6')).toBe(null)
  })
})

test('an interpreter whose default case does not return is refused', async () => {
  const encoded = (await cell()).replace('return "-90_cbb"\n\n', 'break\n\n')
  expect(() => read(encoded)).toThrow('without a handler does not return')
})
