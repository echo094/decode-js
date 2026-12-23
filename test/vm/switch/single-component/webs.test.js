// One variable per web: a register's definitions joined with the reads they reach, each web written
// as its own variable. Each model is built by hand, off any frontend's input path, and each test
// runs the emitted program; reads are made twice where a single read would fold the value away.
import { test, expect } from 'vitest'
import { emitRun } from './models.js'

const global = (destination, name) => ({
  kind: 'global-read',
  destination,
  name,
})
const binary = (destination, operator, left, right) => ({
  kind: 'assign',
  destination,
  value: { kind: 'binary', operator, left, right },
})
const move = (destination, index) => ({
  kind: 'assign',
  destination,
  value: { kind: 'register', index },
})
const result = (source) => ({ kind: 'global-write', name: 'RESULT', source })
const undefinedInto = (destination) => ({
  kind: 'assign',
  destination,
  value: { kind: 'undefined' },
})

// `functions` are `{ registers, entries, paramCount? }`, the first the root; `entries` are
// `[pc, operation, nextPc?]`, a missing nextPc the next pc.
function programModel(functions) {
  const cases = functions.map(({ entries }) =>
    entries.map(([pc, operation, nextPc = pc + 1]) => ({
      pc,
      nextPc,
      operation,
    })),
  )
  const frames = functions.map(({ registers, paramCount = 0 }, id) => ({
    id,
    startPc: cases[id][0].pc,
    regCount: registers,
    paramCount,
    captureCount: id === 0 ? 0 : 1,
    hasRest: false,
  }))
  return {
    schemaVersion: 'decode-js-vm-switch.v2',
    storage: {
      kind: 'register-machine',
      functions: frames.map(({ id, regCount, captureCount }) => ({
        id,
        registerCount: regCount,
        captureCount,
      })),
    },
    functions: { functions: frames },
    instructionsByFunction: new Map(cases.map((list, id) => [id, list])),
    instructionCount: cases.flat().length,
  }
}

const declared = (output) =>
  [...output.matchAll(/__recovered_r_\d+_\d+(?:_\d+)?/g)]
    .map(([name]) => name)
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort()

test('a register reused for an unrelated value is a second variable', () => {
  // R0 = A; R1 = R0 + R0; R0 = B; R2 = R0 * R0; R3 = R1 + R2; RESULT = R3
  const { output, result: value } = emitRun(
    programModel([
      {
        registers: 4,
        entries: [
          [0, global(0, 'A')],
          [1, binary(1, '+', 0, 0)],
          [2, global(0, 'B')],
          [3, binary(2, '*', 0, 0)],
          [4, binary(3, '+', 1, 2)],
          [5, result(3)],
          [6, undefinedInto(0)],
          [7, { kind: 'return', source: 0 }],
        ],
      },
    ]),
    { A: 2, B: 3 },
  )
  expect(value).toBe(13)
  expect(output).toMatch(/__recovered_r_0_0 = A;/)
  expect(output).toMatch(/__recovered_r_0_0_2 = B;/)
})

test('two definitions reaching one read are one variable', () => {
  // R0 = C; if (!R0) goto 4; R1 = A; goto 5; 4: R1 = B; 5: R2 = R1 + R1; RESULT = R2
  const model = programModel([
    {
      registers: 3,
      entries: [
        [0, global(0, 'C')],
        [1, { kind: 'branch', condition: 0, when: 'false', target: 4 }],
        [2, global(1, 'A')],
        [3, { kind: 'jump', target: 5 }],
        [4, global(1, 'B')],
        [5, binary(2, '+', 1, 1)],
        [6, result(2)],
        [7, undefinedInto(0)],
        [8, { kind: 'return', source: 0 }],
      ],
    },
  ])
  const { output, result: value } = emitRun(model, { A: 1, B: 5, C: true })
  expect(value).toBe(2)
  expect(emitRun(model, { A: 1, B: 5, C: false }).result).toBe(10)
  expect(declared(output).filter((name) => name.includes('r_0_1'))).toEqual([
    '__recovered_r_0_1',
  ])
})

test('a register a closure captures stays one variable', () => {
  // root: R0 = A; R1 = closure capturing R0; R0 = B; R2 = R1(); RESULT = R2
  // function 1: R0 = upvalue 0; return R0. The closure reads the binding when it runs: B.
  const { output, result: value } = emitRun(
    programModel([
      {
        registers: 3,
        entries: [
          [0, global(0, 'A')],
          [
            1,
            {
              kind: 'closure',
              destination: 1,
              entry: 20,
              captures: [{ kind: 'local', index: 0 }],
            },
          ],
          [2, global(0, 'B')],
          [
            3,
            {
              kind: 'call',
              mode: 'apply',
              destination: 2,
              callee: 1,
              receiver: { kind: 'none' },
              arguments: { kind: 'fixed', registers: [] },
            },
          ],
          [4, result(2)],
          [5, undefinedInto(2)],
          [6, { kind: 'return', source: 2 }],
        ],
      },
      {
        registers: 1,
        entries: [
          [20, { kind: 'upvalue-read', destination: 0, index: 0 }],
          [21, { kind: 'return', source: 0 }],
        ],
      },
    ]),
    { A: 'a', B: 'b' },
  )
  expect(value).toBe('b')
  expect(declared(output).filter((name) => name.includes('r_0_0'))).toEqual([
    '__recovered_r_0_0',
  ])
})

test("a producer coalesced into its move writes the move's variable", () => {
  // R1 = B; R2 = R1 + R1; R0 = A; R1 = R0 (R0's one use: coalesced, A written to R1);
  // R3 = R1 * R1; R3 = R2 + R3; RESULT = R3
  const { output, result: value } = emitRun(
    programModel([
      {
        registers: 4,
        entries: [
          [0, global(1, 'B')],
          [1, binary(2, '+', 1, 1)],
          [2, global(0, 'A')],
          [3, move(1, 0)],
          [4, binary(3, '*', 1, 1)],
          [5, binary(3, '+', 2, 3)],
          [6, result(3)],
          [7, undefinedInto(0)],
          [8, { kind: 'return', source: 0 }],
        ],
      },
    ]),
    { A: 3, B: 2 },
  )
  expect(value).toBe(13)
  expect(output).toMatch(/__recovered_r_0_1_2 = A;/)
})
