// Program models carrying host code: a VM embedded in a host program whose storage the host also
// reads and writes, its root and a closure each running host statements (`js-block`) and reading
// host values (`expression`). Each model is built by hand, off any frontend's input path, and each
// test runs the emitted program inside a host function that declares the names it uses.
import { test, expect } from 'vitest'
import { parseExpression, parse } from '@babel/parser'
import { emitVmSwitchProgram } from '../../../../src/vm/switch/to-source.js'
import { runSource } from './models.js'

const block = (source) => ({
  kind: 'js-block',
  statements: parse(source).program.body,
})
const expression = (destination, source) => ({
  kind: 'assign',
  destination,
  value: { kind: 'expression', node: parseExpression(source) },
})
const literal = (destination, value) => ({
  kind: 'assign',
  destination,
  value: { kind: 'literal', value },
})
const write = (object, key, value) => ({
  kind: 'property-write',
  object,
  key,
  value,
})

// `functions` are `{ registers, entries, hostParams? }`, the first the root; `entries` are `[pc, operation]`,
// each case's nextPc the next pc.
function programModel(functions) {
  const cases = functions.map(({ entries }) =>
    entries.map(([pc, operation]) => ({ pc, nextPc: pc + 1, operation })),
  )
  const frames = functions.map(({ registers, hostParams, hasRest }, id) => ({
    id,
    startPc: cases[id][0].pc,
    regCount: registers,
    paramCount: 0,
    captureCount: 0,
    hasRest: hasRest ?? false,
    ...(hostParams ? { hostParams } : {}),
  }))
  return {
    schemaVersion: 'decode-js-vm-switch.v2',
    storage: {
      kind: 'register-machine',
      functions: frames.map(({ id, regCount }) => ({
        id,
        registerCount: regCount,
        captureCount: 0,
      })),
    },
    functions: { functions: frames },
    instructionsByFunction: new Map(cases.map((list, id) => [id, list])),
    instructionCount: cases.flat().length,
  }
}

// Runs the program inside `host()`: its body is `before`, the program, then `after`.
function runHost(output, { before = '', after = '' }) {
  const context = { RESULT: undefined }
  runSource(
    `RESULT = (function host() { ${before}\n${output}\n${after} })()`,
    context,
  )
  return context.RESULT
}

test('a program runs host statements and reads host values in its root and in a closure', () => {
  // root: block; R0 = log.length; R1 = closure 1; R2 = holder; holder.f = R1; holder.n = R0
  // function 1: block; R0 = log.length; return R0
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 4,
        entries: [
          [0, block('log.push("root");')],
          [1, expression(0, 'log.length')],
          [2, { kind: 'closure', destination: 1, entry: 20, captures: [] }],
          [3, expression(2, 'holder')],
          [4, literal(3, 'f')],
          [5, write(2, 3, 1)],
          [6, literal(3, 'n')],
          [7, write(2, 3, 0)],
          [8, { kind: 'return', source: 0 }],
        ],
      },
      {
        registers: 1,
        entries: [
          [20, block('log.push("closure:" + log.length);')],
          [21, expression(0, 'log.length')],
          [22, { kind: 'return', source: 0 }],
        ],
      },
    ]),
  )
  expect(output).toContain('log.push("root");')
  expect(output).toContain('log.push("closure:" + log.length);')
  expect(
    runHost(output, {
      before: 'var log = [], holder = {};',
      after: 'return [log.slice(), holder.n, holder.f(), log];',
    }),
  ).toEqual([['root'], 1, 2, ['root', 'closure:1']])
})

test("a program's host read is not moved past a host block that may change it", () => {
  // root: R0 = closure 1; R1 = holder; R2 = "f"; holder.f = R0
  // function 1: R0 = a; block a = 0; return R0. R0's one use is the return: folded, it would
  // read `a` after the block.
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 3,
        entries: [
          [0, { kind: 'closure', destination: 0, entry: 20, captures: [] }],
          [1, expression(1, 'holder')],
          [2, literal(2, 'f')],
          [3, write(1, 2, 0)],
          [4, { kind: 'return', source: 2 }],
        ],
      },
      {
        registers: 1,
        entries: [
          [20, expression(0, 'a')],
          [21, block('a = 0;')],
          [22, { kind: 'return', source: 0 }],
        ],
      },
    ]),
  )
  expect(
    runHost(output, {
      before: 'var a = 1, holder = {};',
      after: 'return [holder.f(), a];',
    }),
  ).toEqual([1, 0])
})

const hostWrite = (name, source) => ({ kind: 'host-write', name, source })

test("a host write assigns the host's variable, its source folded into it", () => {
  // root: R0 = a * 2; b = R0; return R1
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 2,
        entries: [
          [0, expression(0, 'a * 2')],
          [1, hostWrite('b', 0)],
          [2, literal(1, 0)],
          [3, { kind: 'return', source: 1 }],
        ],
      },
    ]),
  )
  expect(output).toContain('b = a * 2;')
  expect(runHost(output, { before: 'var a = 3, b;', after: 'return b;' })).toBe(
    6,
  )
})

test('a host read is not moved past a host write', () => {
  // function 1: R0 = a; R1 = 0; a = R1; return R0. Folded, the return would read `a` after
  // the write.
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 3,
        entries: [
          [0, { kind: 'closure', destination: 0, entry: 20, captures: [] }],
          [1, expression(1, 'holder')],
          [2, literal(2, 'f')],
          [3, write(1, 2, 0)],
          [4, { kind: 'return', source: 2 }],
        ],
      },
      {
        registers: 2,
        entries: [
          [20, expression(0, 'a')],
          [21, literal(1, 0)],
          [22, hostWrite('a', 1)],
          [23, { kind: 'return', source: 0 }],
        ],
      },
    ]),
  )
  expect(
    runHost(output, {
      before: 'var a = 1, holder = {};',
      after: 'return [holder.f(), a];',
    }),
  ).toEqual([1, 0])
})

test('a value that may throw stays ahead of a host write', () => {
  // function 1: R0 = []; R1 = "x"; R2 = R0[R1]; R3 = 0; a = R3; return R2. The read may throw:
  // after the write, a throw would leave `a` written.
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 3,
        entries: [
          [0, { kind: 'closure', destination: 0, entry: 20, captures: [] }],
          [1, expression(1, 'holder')],
          [2, literal(2, 'f')],
          [3, write(1, 2, 0)],
          [4, { kind: 'return', source: 2 }],
        ],
      },
      {
        registers: 4,
        entries: [
          [20, { kind: 'array', destination: 0, elements: [] }],
          [21, literal(1, 'x')],
          [22, { kind: 'property-read', destination: 2, object: 0, key: 1 }],
          [23, literal(3, 0)],
          [24, hostWrite('a', 3)],
          [25, { kind: 'return', source: 2 }],
        ],
      },
    ]),
  )
  expect(output.indexOf('[]["x"]')).toBeGreaterThan(-1)
  expect(output.indexOf('[]["x"]')).toBeLessThan(output.indexOf('a = 0;'))
})

test("a host write in a conditional value's arm is written in the arm's expression", () => {
  // root: R0 = c; if (!R0) goto 6; R2 = 1; x = R2; R1 = "yes"; goto 7; R1 = "no"; out = R1
  const run = (c) =>
    runHost(output, {
      before: `var c = ${c}, x = 0, out;`,
      after: 'return [x, out];',
    })
  const { output } = emitVmSwitchProgram(
    programModel([
      {
        registers: 4,
        entries: [
          [0, expression(0, 'c')],
          [1, { kind: 'branch', condition: 0, when: 'false', target: 6 }],
          [2, literal(2, 1)],
          [3, hostWrite('x', 2)],
          [4, literal(1, 'yes')],
          [5, { kind: 'jump', target: 7 }],
          [6, literal(1, 'no')],
          [7, hostWrite('out', 1)],
          [8, literal(3, 0)],
          [9, { kind: 'return', source: 3 }],
        ],
      },
    ]),
  )
  expect(output).toContain('out = c ? (x = 1, "yes") : "no";')
  expect(run(true)).toEqual([1, 'yes'])
  expect(run(false)).toEqual([0, 'no'])
})

// root: R0 = closure 1; R1 = holder; R2 = "f"; holder.f = R0; return R2
const holding = (registers, entries, hostParams, hasRest) =>
  programModel([
    {
      registers: 3,
      entries: [
        [0, { kind: 'closure', destination: 0, entry: 20, captures: [] }],
        [1, expression(1, 'holder')],
        [2, literal(2, 'f')],
        [3, write(1, 2, 0)],
        [4, { kind: 'return', source: 2 }],
      ],
    },
    { registers, entries, hostParams, hasRest },
  ])

test("a host function's parameters are its host names", () => {
  // function 1 (a, b): R0 = a + b; return R0
  const { output } = emitVmSwitchProgram(
    holding(
      1,
      [
        [20, expression(0, 'a + b')],
        [21, { kind: 'return', source: 0 }],
      ],
      ['a', 'b'],
    ),
  )
  expect(output).toContain('function (a, b) {')
  expect(
    runHost(output, {
      before: 'var holder = {};',
      after: 'return holder.f(2, 3);',
    }),
  ).toBe(5)
})

test("a host function's rest parameter is its last host name", () => {
  // function 1 (a, ...rest): R0 = a + rest.length; return R0
  const { output } = emitVmSwitchProgram(
    holding(
      1,
      [
        [20, expression(0, 'a + rest.length')],
        [21, { kind: 'return', source: 0 }],
      ],
      ['a', 'rest'],
      true,
    ),
  )
  expect(output).toContain('function (a, ...rest) {')
  expect(
    runHost(output, {
      before: 'var holder = {};',
      after: 'return holder.f(10, 1, 2, 3);',
    }),
  ).toBe(13)
})

test("a host function's register 0 does not receive its call's arguments", () => {
  // function 1 (): return R0, never written: the register file holds no argument array.
  const { output } = emitVmSwitchProgram(
    holding(1, [[20, { kind: 'return', source: 0 }]], []),
  )
  expect(output).not.toContain('arguments')
  expect(
    runHost(output, {
      before: 'var holder = {};',
      after: 'return [holder.f(1, 2)];',
    }),
  ).toEqual([undefined])
})
