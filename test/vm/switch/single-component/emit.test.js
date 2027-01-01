import { test, expect } from 'vitest'
import { emitVmSwitchProgram } from '../../../../src/vm/switch/to-source.js'
import {
  runSource,
  sourceSwitchModel,
  withCases,
  casesOf,
  twoArmed,
  armOrder,
  literalOf,
  compareInto,
  placed,
  writesOf,
} from './models.js'

test.each(['structured', 'dispatch'])(
  '%s: DEBUGGER emits no statement and preserves the following effect',
  (mode) => {
    const operations = [
      { kind: 'assign', destination: 0, value: { kind: 'literal', value: 7 } },
      { kind: 'debugger' },
      { kind: 'global-write', name: 'RESULT', source: 0 },
      { kind: 'return', source: 0 },
    ]
    const model = withCases(
      operations.map((operation, pc) => ({ pc, nextPc: pc + 1, operation })),
      1,
    )
    const { output } = emitVmSwitchProgram(model, {
      dispatch: mode === 'dispatch',
    })
    expect(output).not.toContain('debugger;')
    expect(output).not.toContain('void 0;')
    expect(output.includes('__recovered_dispatch')).toBe(mode === 'dispatch')
    const context = { RESULT: null }
    context.globalThis = context
    runSource(output, context)
    expect(context.RESULT).toBe(7)
  },
)

test.each([
  // The compiler's `if (C) A else B`: the predicate is written as the source wrote it.
  ['jump-if-false', 'false', [], 'if (C) {', ['fallthrough', 'branch']],
  // Already positive: the branch target's arm stays first.
  ['jump-if-true', 'true', [], 'if (C) {', ['branch', 'fallthrough']],
  // `if (!C) A else B`: the source's own negation stays.
  [
    'a negated test',
    'false',
    [
      {
        kind: 'assign',
        destination: 1,
        value: { kind: 'unary', operator: '!', source: 0 },
      },
    ],
    'if (!C) {',
    ['fallthrough', 'branch'],
  ],
])(
  'a two-armed conditional is written with its positive test first: %s',
  (name, when, prefix, head, order) => {
    const model = casesOf(twoArmed(when, prefix), 3)
    expect(model.instructionCount).toBe(prefix.length + 9)
    const { output } = emitVmSwitchProgram(model)
    expect(output).toContain(head)
    expect(output).toContain('} else {')
    expect(armOrder(output)).toEqual(order)
  },
)

test('a two-armed conditional runs the arm its test selects', () => {
  for (const [when, C, expected] of [
    ['false', true, 'fallthrough'],
    ['false', false, 'branch'],
    ['true', true, 'branch'],
    ['true', false, 'fallthrough'],
  ]) {
    const { output } = emitVmSwitchProgram(casesOf(twoArmed(when), 3))
    const context = { C, R: null }
    context.globalThis = context
    runSource(output, context)
    expect(context.R).toBe(expected)
  }
})

test('declines a throw after handler pop, which is not a transfer', () => {
  const operations = [
    { kind: 'catch-setup', target: 4, exceptionRegister: 0 },
    { kind: 'assign', destination: 1, value: { kind: 'literal', value: 7 } },
    { kind: 'handler-pop' },
    { kind: 'throw', source: 1 },
    { kind: 'global-write', name: 'CAUGHT', source: 0 },
    { kind: 'return', source: 0 },
  ]
  const model = casesOf(operations, 2)
  // After TRY_END the code is no longer protected but would sit inside the native try
  // block; the compiler only places transfers there, so anything else declines.
  expect(() => emitVmSwitchProgram(model)).toThrowError(/is not a transfer/)
})

test('declines an effect after handler pop, which is not a transfer', () => {
  const operations = [
    { kind: 'assign', destination: 0, value: { kind: 'literal', value: 9 } },
    { kind: 'catch-setup', target: 6, exceptionRegister: 1 },
    { kind: 'assign', destination: 2, value: { kind: 'literal', value: 7 } },
    { kind: 'handler-pop' },
    { kind: 'global-write', name: 'RESULT', source: 0 },
    { kind: 'return', source: 2 },
    { kind: 'return', source: 1 },
  ]
  const model = casesOf(operations, 3)
  // After TRY_END the code is no longer protected but would sit inside the native try
  // block; the compiler only places transfers there, so anything else declines.
  expect(() => emitVmSwitchProgram(model)).toThrowError(/is not a transfer/)
})

test('declines normal-completion work after handler pop', () => {
  const operations = [
    { kind: 'assign', destination: 0, value: { kind: 'literal', value: 9 } },
    { kind: 'catch-setup', target: 6, exceptionRegister: 1 },
    { kind: 'global-write', name: 'BODY', source: 0 },
    { kind: 'handler-pop' },
    { kind: 'global-write', name: 'NORMAL', source: 0 },
    { kind: 'jump', target: 7 },
    { kind: 'global-write', name: 'CAUGHT', source: 1 },
    { kind: 'global-write', name: 'RESULT', source: 0 },
    { kind: 'return', source: 0 },
  ]
  const model = casesOf(operations, 2)
  // The normal completion's work between TRY_END and its jump is not compiler grammar.
  expect(() => emitVmSwitchProgram(model)).toThrowError(/is not a transfer/)
})

test('a finalizer that never completes leaves its resume unreachable and stays native', () => {
  // The compiler's `try { } finally { RESULT = 2; return 2; }`: the resume after the finalizer's
  // return, the throw pad and after_finally are unreachable, yet the resume is the region's own.
  const operations = [
    {
      kind: 'finally-setup',
      target: 4,
      continuation: 1,
      payload: 2,
      throwPad: 8,
    },
    { kind: 'handler-pop' },
    { kind: 'assign', destination: 1, value: { kind: 'literal', value: 9 } },
    { kind: 'jump', target: 4 },
    { kind: 'assign', destination: 3, value: { kind: 'literal', value: 2 } },
    { kind: 'global-write', name: 'RESULT', source: 3 },
    { kind: 'return', source: 3 },
    { kind: 'indirect-jump', source: 1 },
    { kind: 'throw', source: 2 },
    { kind: 'assign', destination: 3, value: { kind: 'literal', value: 0 } },
    { kind: 'return', source: 3 },
  ]
  const { output, simplification } = emitVmSwitchProgram(casesOf(operations, 4))
  expect(output).toMatch(/try \{\s*\} finally \{/)
  // The resume, the throw pad and after_finally are dropped, not rendered.
  expect(output).not.toMatch(/if \(false\)/)
  expect(simplification.summary.provenUnreachable).toBe(4)
  const context = { RESULT: null }
  context.globalThis = context
  runSource(output, context)
  expect(context.RESULT).toBe(2)
})

test('emits a source-switch model without numeric wordcode', () => {
  const model = sourceSwitchModel()
  const { output } = emitVmSwitchProgram(model)
  const context = { RESULT: null }
  context.globalThis = context
  runSource(output, context)
  expect(context.RESULT).toBe(7)
  expect(output).not.toContain('BYTECODE')
  expect(output).not.toContain('__recovered_dispatch')
})

test('retains a catch dispatch when a typed case installs a handler', () => {
  const model = withCases(
    [
      {
        pc: 0,
        nextPc: 1,
        operation: { kind: 'catch-setup', target: 3, exceptionRegister: 0 },
      },
      {
        pc: 1,
        nextPc: 2,
        operation: {
          kind: 'assign',
          destination: 1,
          value: { kind: 'literal', value: 'boom' },
        },
      },
      { pc: 2, nextPc: 3, operation: { kind: 'throw', source: 1 } },
      {
        pc: 3,
        nextPc: 4,
        operation: { kind: 'global-write', name: 'RESULT', source: 0 },
      },
      { pc: 4, nextPc: 5, operation: { kind: 'return', source: 0 } },
    ],
    2,
  )
  const { output } = emitVmSwitchProgram(model, { dispatch: true })
  const context = { RESULT: null }
  context.globalThis = context
  runSource(output, context)
  expect(context.RESULT).toBe('boom')
  expect(output).toContain('catch (__recovered_error)')
  expect(output).toContain('switch (__recovered_handler.register)')
})

// `i = i + 1`, the register 5 holding 1.
const step = {
  kind: 'assign',
  destination: 0,
  value: { kind: 'binary', operator: '+', left: 0, right: 5 },
}

// `while (i < 3) { body }` with i from 0: the body ends in an `if` whose arms each jump to the head.
const loopEndingInIf = (body) =>
  casesOf(
    [
      literalOf(0, 0),
      literalOf(3, 1),
      literalOf(1, 5),
      compareInto(2, '<', 0, 1),
      { kind: 'branch', condition: 2, when: 'false', target: 5 + body.length },
      ...body,
      { kind: 'global-write', name: 'RESULT', source: 0 },
      { kind: 'return', source: 0 },
    ],
    6,
  )

test.each([
  // `if (i < 1) { A = i; i++ } else { B = i; i++ }`: both arms keep code.
  [
    'both arms keep code',
    [
      literalOf(1, 3),
      compareInto(4, '<', 0, 3),
      { kind: 'branch', condition: 4, when: 'false', target: 11 },
      { kind: 'global-write', name: 'A', source: 0 },
      step,
      { kind: 'jump', target: 3 },
      { kind: 'global-write', name: 'B', source: 0 },
      step,
      { kind: 'jump', target: 3 },
    ],
    'if (__recovered_r_0_0 < 1) {',
    { A: 0, B: 2 },
  ],
  // `i++; if (i < 2) continue; B = i`: the arm that only goes back is not written.
  [
    'an arm only goes back',
    [
      step,
      literalOf(2, 3),
      compareInto(4, '<', 0, 3),
      { kind: 'branch', condition: 4, when: 'false', target: 10 },
      { kind: 'jump', target: 3 },
      { kind: 'global-write', name: 'B', source: 0 },
      { kind: 'jump', target: 3 },
    ],
    'if (!(__recovered_r_0_0 < 2)) {',
    { A: null, B: 3 },
  ],
])(
  'a loop body ending in an if writes no continue where its arms end: %s',
  (name, body, head, globals) => {
    const { output } = emitVmSwitchProgram(loopEndingInIf(body))
    expect(output).toContain('while (__recovered_r_0_0 < 3) {')
    expect(output).toContain(head)
    expect(output).not.toContain('continue')
    const context = { A: null, B: null, RESULT: null }
    context.globalThis = context
    runSource(output, context)
    expect(context).toMatchObject({ ...globals, RESULT: 3 })
  },
)

// `for (i = 0; i < 3; i++) { if (i < 2) { if (i === 0) continue; X = i } if (i > 0) { Y = i } }`:
// the early `continue` makes the update the loop's continue target, where the last `if`'s empty
// arm closes; its other arm's `continue` and the one the walk writes after it both end the body.
test('a back edge the body ends with is dropped, and then the one it uncovers', () => {
  const body = [
    literalOf(2, 3),
    compareInto(4, '<', 0, 3),
    { kind: 'branch', condition: 4, when: 'false', target: 13 },
    literalOf(0, 3),
    compareInto(4, '===', 0, 3),
    { kind: 'branch', condition: 4, when: 'false', target: 12 },
    { kind: 'jump', target: 18 },
    { kind: 'global-write', name: 'X', source: 0 },
    literalOf(0, 3),
    compareInto(4, '>', 0, 3),
    { kind: 'branch', condition: 4, when: 'false', target: 18 },
    { kind: 'global-write', name: 'Y', source: 0 },
    { kind: 'jump', target: 18 },
    step,
    { kind: 'jump', target: 3 },
  ]
  const { output } = emitVmSwitchProgram(loopEndingInIf(body))
  expect(output).toMatch(/^\s*for \(/m)
  expect(output.match(/continue;/g)).toHaveLength(1)
  expect(output).toMatch(/globalThis\["Y"\] = __recovered_r_0_0;\s*\}\s*\}/)
  const context = { X: null, Y: null, RESULT: null }
  context.globalThis = context
  runSource(output, context)
  expect(context).toMatchObject({ X: 1, Y: 2, RESULT: 3 })
})

test.each([
  [
    // `return 'v'`: its value goes to the payload r2, which the pad returns.
    'a return',
    [
      literalOf('v', 0),
      {
        kind: 'assign',
        destination: 2,
        value: { kind: 'register', index: 0 },
      },
    ],
    [{ kind: 'return', source: 2 }],
    /if \(C\) \{[^}]*return (?:\w+|"v");\s*\}/,
  ],
  [
    // `L: { try { if (C) break L; ... } ... }`: code no reachable statement ends at.
    'a jump where no statement ends',
    [],
    [{ kind: 'jump', target: 'past' }],
    /if \(C\) \{\s*return;\s*\}/,
  ],
])(
  'an exit whose finalizer never completes is written, though its pad never runs: %s',
  (name, payload, pad, written) => {
    // The compiler's `try { if (C) <exit>; B = 'b'; } finally { F = 'f'; return; }`.
    const operations = placed([
      {
        kind: 'finally-setup',
        target: 'finalizer',
        continuation: 1,
        payload: 2,
        throwPad: 'rethrow',
      },
      { kind: 'global-read', destination: 0, name: 'C' },
      { kind: 'branch', condition: 0, when: 'false', target: 'rest' },
      ...payload,
      literalOf({ place: 'pad' }, 1),
      { kind: 'handler-pop' },
      { kind: 'jump', target: 'finalizer' },
      'rest',
      literalOf('b', 0),
      { kind: 'global-write', name: 'B', source: 0 },
      // The body's own end pops first.
      { kind: 'handler-pop' },
      literalOf({ place: 'after' }, 1),
      { kind: 'jump', target: 'finalizer' },
      'finalizer',
      literalOf('f', 0),
      { kind: 'global-write', name: 'F', source: 0 },
      { kind: 'return', source: 0 },
      { kind: 'indirect-jump', source: 1 },
      'rethrow',
      { kind: 'throw', source: 2 },
      'after',
      { kind: 'global-write', name: 'AFTER', source: 0 },
      'pad',
      ...pad,
      'past',
      { kind: 'global-write', name: 'PAST', source: 0 },
      { kind: 'return', source: 0 },
    ])
    const { output } = emitVmSwitchProgram(casesOf(operations, 4))
    expect(output).toMatch(written)
    expect(writesOf(output, { C: [1] })).toEqual([['F', 'f']])
    expect(writesOf(output, { C: [0] })).toEqual([
      ['B', 'b'],
      ['F', 'f'],
    ])
  },
)
