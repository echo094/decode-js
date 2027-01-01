import { test, expect } from 'vitest'
import { emitVmSwitchProgram } from '../../../../../src/vm/switch/to-source.js'
import {
  runSource,
  casesOf,
  switchInFunction,
  runSwitch,
  runRoutes,
  literalOf,
  compareInto,
  placed,
  writesOf,
} from '../models.js'

test("a switch's own break past a later clause takes no labeled block", () => {
  // The compiler's `switch (X) { case 1: R = 'one'; break; case 2: A = 'two'; case 3: B = 'three';
  // break; default: R = 'default'; } E = 'end';`: case 1's break skips the clauses after it, yet
  // not every clause body reaches anything before the switch's end, so it is a plain `break`.
  const value = (destination, literal) => ({
    kind: 'assign',
    destination,
    value: { kind: 'literal', value: literal },
  })
  const test = (literal, miss) => [
    value(1, literal),
    {
      kind: 'assign',
      destination: 2,
      value: { kind: 'binary', operator: '===', left: 0, right: 1 },
    },
    { kind: 'branch', condition: 2, when: 'false', target: miss },
  ]
  const operations = [
    { kind: 'global-read', destination: 0, name: 'X' },
    ...test(1, 5),
    { kind: 'jump', target: 14 },
    ...test(2, 9),
    { kind: 'jump', target: 17 },
    ...test(3, 13),
    { kind: 'jump', target: 19 },
    { kind: 'jump', target: 22 },
    value(1, 'one'),
    { kind: 'global-write', name: 'R', source: 1 },
    { kind: 'jump', target: 24 },
    value(1, 'two'),
    { kind: 'global-write', name: 'A', source: 1 },
    value(1, 'three'),
    { kind: 'global-write', name: 'B', source: 1 },
    { kind: 'jump', target: 24 },
    value(1, 'default'),
    { kind: 'global-write', name: 'R', source: 1 },
    value(1, 'end'),
    { kind: 'global-write', name: 'E', source: 1 },
    { kind: 'return', source: 1 },
  ]
  const { output } = emitVmSwitchProgram(casesOf(operations, 3))
  expect(output).toContain('switch (')
  expect(output).not.toContain('__recovered_block_')
  // The switch compares its labels itself: no compare statement, no label run.
  expect(output).not.toContain('===')
  for (const label of [1, 2, 3]) expect(output).toContain(`case ${label}:`)
  for (const [X, expected] of [
    [1, ['one', null, null]],
    [2, [null, 'two', 'three']],
    [3, [null, null, 'three']],
    [4, ['default', null, null]],
  ]) {
    const context = { X, R: null, A: null, B: null, E: null }
    context.globalThis = context
    runSource(output, context)
    expect([context.R, context.A, context.B, context.E]).toEqual([
      ...expected,
      'end',
    ])
  }
})

test('a discriminant only the compares read is still bound and declared once the compares go', () => {
  const { output } = emitVmSwitchProgram(switchInFunction())
  expect(output).toContain('switch (__recovered_r_1_0)')
  expect(output).toContain('function (__recovered_r_1_0) {')
  expect(output).not.toContain('===')
  expect(output).toContain('case 1:')
  expect(output).toContain('case 2:')
  expect(runSwitch(output, ['A', 'B'], [1, 2, 3])).toEqual([
    ['a', 'b'],
    [null, 'b'],
    [null, null],
  ])
})

test.each([
  [
    // `T = <the last compare>;` after the switch reads the compares' register.
    'a compare also read after the switch',
    { after: [{ kind: 'global-write', name: 'T', source: 2 }] },
    ['A', 'B', 'T'],
    [
      ['a', 'b', true],
      [null, 'b', true],
      [null, null, false],
    ],
  ],
  [
    // A closure captures the compares' register: the function it creates may read it at any call.
    'a compare register a closure captures',
    { captured: true },
    ['A', 'B'],
    [
      ['a', 'b'],
      [null, 'b'],
      [null, null],
    ],
  ],
])(
  'a compare stays where something else reads it: %s',
  (name, shape, names, rows) => {
    const { output } = emitVmSwitchProgram(switchInFunction(shape))
    expect(output).toContain('__recovered_r_1_0 === 1')
    expect(output).toContain('__recovered_r_1_0 === 2')
    expect(runSwitch(output, names, [1, 2, 3])).toEqual(rows)
  },
)

test('`case g():` keeps the call in its label, and the compare goes', () => {
  // case 2's value is `g()`, a call of the parameter g into r3, which its label evaluates.
  const { output } = emitVmSwitchProgram(
    switchInFunction({
      withG: true,
      value2: [
        {
          kind: 'call',
          mode: 'apply',
          destination: 3,
          receiver: { kind: 'none' },
          callee: 1,
          arguments: { kind: 'fixed', registers: [] },
        },
      ],
    }),
  )
  expect(output).not.toContain('===')
  const calls = []
  const rows = [1, 2, 3].map((X) => {
    const context = { X, A: null, B: null, G: () => (calls.push(X), 2) }
    context.globalThis = context
    runSource(output, context)
    return [context.A, context.B]
  })
  expect(rows).toEqual([
    ['a', 'b'],
    [null, 'b'],
    [null, null],
  ])
  // G runs only when case 1 misses, as the chain runs it.
  expect(calls).toEqual([2, 3])
})

test.each([
  [
    'the default',
    19,
    21,
    [
      ['R1', 'T', 'E'],
      ['R2', 'T', 'E'],
      ['D', 'E'],
    ],
  ],
  [
    'a case',
    21,
    19,
    [
      ['R1', 'T', 'E'],
      ['R2', 'E'],
      ['D', 'T', 'E'],
    ],
  ],
])(
  'a tail two clauses share follows the switch where another clause skips it: %s',
  (name, afterCase2, afterDefault, written) => {
    // `L: { switch (X) { case 1: R1; break; case 2: R2; break; default: D; break L; } T; } E;`, or
    // with the `break L` in case 2: no clause can hold T, so the switch ends there.
    const value = (destination, literal) => ({
      kind: 'assign',
      destination,
      value: { kind: 'literal', value: literal },
    })
    const write = (global) => [
      value(1, global),
      { kind: 'global-write', name: global, source: 1 },
    ]
    const test = (literal, miss) => [
      value(1, literal),
      {
        kind: 'assign',
        destination: 2,
        value: { kind: 'binary', operator: '===', left: 0, right: 1 },
      },
      { kind: 'branch', condition: 2, when: 'false', target: miss },
    ]
    const operations = [
      { kind: 'global-read', destination: 0, name: 'X' },
      ...test(1, 5),
      { kind: 'jump', target: 10 },
      ...test(2, 9),
      { kind: 'jump', target: 13 },
      { kind: 'jump', target: 16 },
      ...write('R1'),
      { kind: 'jump', target: 19 },
      ...write('R2'),
      { kind: 'jump', target: afterCase2 },
      ...write('D'),
      { kind: 'jump', target: afterDefault },
      ...write('T'),
      ...write('E'),
      { kind: 'return', source: 1 },
    ]
    const { output } = emitVmSwitchProgram(casesOf(operations, 3))
    expect(output).toContain('switch (')
    expect(output.match(/= "T"/g)).toHaveLength(1)
    runRoutes(
      output,
      ['R1', 'R2', 'D', 'T', 'E'],
      written.map((names, index) => [{ X: index + 1 }, names]),
    )
  },
)

// `for (i = 0; i < 4; i++) { switch (i) { <first> case 1: case 2: A = i; break; default: B = i; }
// C = i; }` in the compiler's layout: every body goes on to `C = i`, which ends at the loop's only
// back edge as an update does. `case 0: continue;` as `first` jumps to the update itself.
const caseTest = (value, match) => [
  literalOf(value, 2),
  compareInto(3, '===', 0, 2),
  { kind: 'branch', condition: 3, when: 'true', target: match },
]
const write = (name) => ({ kind: 'global-write', name, source: 0 })

test.each([
  [
    'every body running into it',
    [],
    ['B0', 'C0', 'A1', 'C1', 'A2', 'C2', 'B3', 'C3'],
  ],
  [
    'a body continuing past it',
    caseTest(0, 'update'),
    ['A1', 'C1', 'A2', 'C2', 'B3', 'C3'],
  ],
])(
  "a switch before a loop's last statement ends at that statement: %s",
  (name, first, expected) => {
    const operations = placed([
      literalOf(0, 0),
      'head',
      literalOf(4, 1),
      compareInto(2, '<', 0, 1),
      { kind: 'branch', condition: 2, when: 'false', target: 'end' },
      ...first,
      ...caseTest(1, 'shared'),
      ...caseTest(2, 'shared'),
      { kind: 'jump', target: 'default' },
      'shared',
      write('A'),
      { kind: 'jump', target: 'last' },
      'default',
      write('B'),
      'last',
      write('C'),
      'update',
      literalOf(1, 2),
      compareInto(0, '+', 0, 2),
      { kind: 'jump', target: 'head' },
      'end',
      literalOf(undefined, 2),
      { kind: 'return', source: 2 },
    ])
    const { output } = emitVmSwitchProgram(casesOf(operations, 4))
    expect(output).toMatch(
      /case 1:\s*case 2:\s*globalThis\["A"\] = \w+;\s*break;/,
    )
    expect(output).toMatch(
      /default:\s*globalThis\["B"\] = \w+;\s*\}\s*globalThis\["C"\] = \w+;/,
    )
    expect(writesOf(output).map((entry) => entry.join(''))).toEqual(expected)
  },
)

test.each([
  [
    // `switch (X) { case 1: while (N < 2) { A = N; N = N + 1; } break; case 2: B; case 3: C; break;
    // default: D; } E;`
    'the first clause',
    ['loop', 'B', 'C', 'D'],
    [
      ['A0', 'A1', 'E0'],
      ['B0', 'C0', 'E0'],
      ['C0', 'E0'],
      ['D0', 'E0'],
    ],
  ],
  [
    // The same with the loop as the default, after `case 3: D; break;`.
    'the last clause',
    ['B', 'C', 'D', 'loop'],
    [
      ['B0', 'C0', 'E0'],
      ['C0', 'E0'],
      ['D0', 'E0'],
      ['A0', 'A1', 'E0'],
    ],
  ],
])(
  'a loop that ends a clause ends where the switch does: %s',
  (name, bodies, expected) => {
    // N is r5, X is r4, and the other writes are of r0, 0.
    const loop = [
      'head',
      literalOf(2, 1),
      compareInto(3, '<', 5, 1),
      { kind: 'branch', condition: 3, when: 'false', target: 'exit' },
      { kind: 'global-write', name: 'A', source: 5 },
      literalOf(1, 2),
      compareInto(5, '+', 5, 2),
      { kind: 'jump', target: 'head' },
      'exit',
      { kind: 'jump', target: 'end' },
    ]
    const bodyOf = (body, index) => [
      `body${index}`,
      ...(body === 'loop' ? loop : [write(body)]),
      ...(['C', 'D'].includes(body) ? [{ kind: 'jump', target: 'end' }] : []),
    ]
    const test = (value, match) => [
      literalOf(value, 2),
      compareInto(3, '===', 4, 2),
      { kind: 'branch', condition: 3, when: 'true', target: match },
    ]
    const operations = placed([
      { kind: 'global-read', destination: 4, name: 'X' },
      literalOf(0, 0),
      literalOf(0, 5),
      ...test(1, 'body0'),
      ...test(2, 'body1'),
      ...test(3, 'body2'),
      { kind: 'jump', target: 'body3' },
      ...bodies.flatMap(bodyOf),
      'end',
      write('E'),
      literalOf(undefined, 2),
      { kind: 'return', source: 2 },
    ])
    const { output } = emitVmSwitchProgram(casesOf(operations, 6))
    expect(output).toContain('switch (')
    expect(output).toMatch(/while \(\w+ < 2\)/)
    expect(output).not.toMatch(/__recovered_(?:loop|switch|block)_/)
    expect(
      expected.map((_, index) =>
        writesOf(output, { X: [index + 1] }).map((entry) => entry.join('')),
      ),
    ).toEqual(expected)
  },
)
