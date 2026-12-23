// Region models: one function's cases written as statements of a host, the shapes a frontend that
// keeps its host's JavaScript hands over (`js-block`, the `expression` value, `leave`). Each model
// is built by hand, off any frontend's input path, and each test runs the emitted statements inside
// a host function.
import { test, expect } from 'vitest'
import { parseExpression, parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { emitVmSwitchRegion } from '../../../../src/vm/switch/to-source.js'
import { runSource } from './models.js'

const block = (source) => ({
  kind: 'js-block',
  statements: parse(source, { allowReturnOutsideFunction: true }).program.body,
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

// `entries` are `[pc, operation, nextPc?]`; a missing nextPc is pc + 1.
function regionModel(entries, registerCount) {
  const cases = entries.map(([pc, operation, nextPc = pc + 1]) => ({
    pc,
    nextPc,
    operation,
  }))
  return {
    schemaVersion: 'decode-js-vm-switch.v2',
    storage: {
      kind: 'register-machine',
      functions: [{ id: 0, registerCount, captureCount: 0 }],
    },
    functions: {
      functions: [
        {
          id: 0,
          startPc: cases[0].pc,
          regCount: registerCount,
          paramCount: 0,
          captureCount: 0,
          hasRest: false,
        },
      ],
    },
    instructionsByFunction: new Map([[0, cases]]),
    instructionCount: cases.length,
  }
}

const emit = (model) => emitVmSwitchRegion(model, { label: 'region' })
const text = (statements) => generate(t.program(statements)).code

// Runs `host(params)`: its body is `before`, the region, then `after`.
function runHost(statements, { params = [], args = [], before = '', after = '' }) {
  const source = `RESULT = (function host(${params.join(',')}) { ${before}
${text(statements)}
${after} })(${args.map((value) => JSON.stringify(value)).join(',')})`
  const context = { RESULT: undefined }
  runSource(source, context)
  return context.RESULT
}

test('a straight region is its block followed by what comes after it', () => {
  const { statements } = emit(
    regionModel([
      [0, block('log.push(1); log.push(2);')],
      [1, { kind: 'leave' }],
    ], 0),
  )
  expect(text(statements)).toBe('log.push(1);\nlog.push(2);')
  expect(
    runHost(statements, { before: 'var log = [];', after: 'log.push(3); return log' }),
  ).toEqual([1, 2, 3])
})

test('a branch on an expression is a native if over the host names', () => {
  // 0: c = x > 0; 1: if (!c) goto 4; 2: block A; 3: goto 5; 4: block B; 5: leave
  const model = regionModel([
    [0, expression(0, 'x > 0')],
    [1, { kind: 'branch', condition: 0, when: 'false', target: 4 }],
    [2, block('y = "positive";')],
    [3, { kind: 'jump', target: 5 }],
    [4, block('y = "other";')],
    [5, { kind: 'leave' }],
  ], 1)
  const { statements } = emit(model)
  expect(text(statements)).toMatch(/if \(x > 0\)/)
  expect(text(statements)).not.toContain('__recovered_r_')
  const run = (x) =>
    runHost(statements, { params: ['x'], args: [x], before: 'var y;', after: 'return y' })
  expect(run(3)).toBe('positive')
  expect(run(-1)).toBe('other')
})

test('a cycle through a branch is a native loop, and leaving it continues the host', () => {
  // 0: c = i < 3; 1: if (!c) goto 4; 2: block i++; 3: goto 0; 4: leave
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'i < 3')],
      [1, { kind: 'branch', condition: 0, when: 'false', target: 4 }],
      [2, block('log.push(i); i++;')],
      [3, { kind: 'jump', target: 0 }],
      [4, { kind: 'leave' }],
    ], 1),
  )
  expect(text(statements)).toMatch(/while \(i < 3\)/)
  expect(
    runHost(statements, { before: 'var i = 0, log = [];', after: 'log.push("after"); return log' }),
  ).toEqual([0, 1, 2, 'after'])
})

test("a return in a region is the host's return", () => {
  // 0: c = flag; 1: if (!c) goto 4; 2: v = value * 2; 3: return v; 4: leave
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'flag')],
      [1, { kind: 'branch', condition: 0, when: 'false', target: 4 }],
      [2, expression(1, 'value * 2')],
      [3, { kind: 'return', source: 1 }],
      [4, { kind: 'leave' }],
    ], 2),
  )
  const run = (flag) =>
    runHost(statements, {
      params: ['flag', 'value'],
      args: [flag, 21],
      after: 'return "fell through"',
    })
  expect(run(true)).toBe(42)
  expect(run(false)).toBe('fell through')
})

test('an exit ending an arm of the last if of a region is not written', () => {
  // `if (!stop) { a; leave } if (!x) { b; leave } leave`: only the first exit has code after it.
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'stop')],
      [1, { kind: 'branch', condition: 0, when: 'true', target: 4 }],
      [2, block('log.push("a");')],
      [3, { kind: 'leave' }],
      [4, expression(1, 'x')],
      [5, { kind: 'branch', condition: 1, when: 'true', target: 8 }],
      [6, block('log.push("b");')],
      [7, { kind: 'leave' }],
      [8, { kind: 'leave' }],
    ], 2),
  )
  const run = (stop, x) =>
    runHost(statements, {
      params: ['stop', 'x'],
      args: [stop, x],
      before: 'var log = [];',
      after: 'log.push("after"); return log',
    })
  expect(text(statements).match(/break region/g)).toHaveLength(1)
  expect(run(false, false)).toEqual(['a', 'after'])
  expect(run(true, false)).toEqual(['b', 'after'])
  expect(run(true, true)).toEqual(['after'])
})

test('a region whose every exit ends it takes no label', () => {
  // `if (p) leave; leave`: the test is all that is left, and a missing `p` still throws.
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'p')],
      [1, { kind: 'branch', condition: 0, when: 'false', target: 3 }],
      [2, { kind: 'leave' }],
      [3, { kind: 'leave' }],
    ], 1),
  )
  expect(text(statements)).not.toContain('region')
  expect(() => runHost(statements, {})).toThrow('p is not defined')
})

// The tests are a switch only where its bodies share routes an if chain cannot express; these
// bodies are disjoint, so the chain stays nested ifs.
test('an entry chosen by === tests on one selector selects its body', () => {
  // r0 = selector; each test r1 = r0 === i, branch to its entry; default last.
  const entries = [[0, expression(0, 'which - 0')]]
  let pc = 1
  const targets = [100, 200, 300]
  targets.forEach((target, index) => {
    entries.push([pc, literal(2, index)])
    entries.push([pc + 1, { kind: 'assign', destination: 1, value: { kind: 'binary', operator: '===', left: 0, right: 2 } }])
    entries.push([pc + 2, { kind: 'branch', condition: 1, when: 'true', target }])
    pc += 3
  })
  entries.push([pc, { kind: 'jump', target: 400 }])
  for (const [index, target] of [...targets, 400].entries())
    entries.push(
      [target, block(`log.push(${index});`)],
      [target + 1, { kind: 'leave' }],
    )
  const { statements } = emit(regionModel(entries, 3))
  expect(text(statements)).toMatch(/__recovered_r_0_0 === 2/)
  const run = (which) =>
    runHost(statements, {
      params: ['which'],
      args: [which],
      before: 'var log = [];',
      after: 'return log',
    })
  expect(run(0)).toEqual([0])
  expect(run(2)).toEqual([2])
  expect(run(7)).toEqual([3])
})

test('an expression is not moved past a block that may change what it reads', () => {
  // 0: c = a; 1: block a = 0; 2: if (!c) goto 5; 3: block; 4: leave; 5: block; 6: leave
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'a')],
      [1, block('a = 0;')],
      [2, { kind: 'branch', condition: 0, when: 'false', target: 5 }],
      [3, block('log.push("was set");'), 4],
      [4, { kind: 'leave' }],
      [5, block('log.push("was clear");'), 6],
      [6, { kind: 'leave' }],
    ], 1),
  )
  expect(
    runHost(statements, { before: 'var a = 1, log = [];', after: 'return log' }),
  ).toEqual(['was set'])
})

// Nested loops whose inner loop is the outer body's last statement, the outer header a jump-only
// block: the inner exit is the outer loop's back edge, and the walks through jump steps stop at
// the header. (The plain form is the cell `nested-loop-ends-outer-body`.)
const nestedLoopsText =
  'log.push("start");\nwhile (j = 0, i++ < 2) {\n  while (j++ < 2) {\n    log.push(i + ":" + j);\n  }\n}'
const runNestedLoops = (statements) =>
  runHost(statements, { before: 'var i = 0, j, log = [];', after: 'return log' })

test('an inner loop ending the body of a loop whose header is a jump step continues it', () => {
  // 0: block; 1: goto 2; 2: goto 3 (the outer header); 3: c = outer test; 4: if (!c) goto 10;
  // 5: d = inner test; 6: if (!d) goto 9; 7: block; 8: goto 5; 9: goto 2; 10: leave
  const { statements } = emit(
    regionModel([
      [0, block('log.push("start");')],
      [1, { kind: 'jump', target: 2 }],
      [2, { kind: 'jump', target: 3 }],
      [3, expression(0, '(j = 0, i++ < 2)')],
      [4, { kind: 'branch', condition: 0, when: 'false', target: 10 }],
      [5, expression(1, 'j++ < 2')],
      [6, { kind: 'branch', condition: 1, when: 'false', target: 9 }],
      [7, block('log.push(i + ":" + j);')],
      [8, { kind: 'jump', target: 5 }],
      [9, { kind: 'jump', target: 2 }],
      [10, { kind: 'leave' }],
    ], 2),
  )
  expect(text(statements)).toBe(nestedLoopsText)
  expect(runNestedLoops(statements)).toEqual(['start', '1:1', '1:2', '2:1', '2:2'])
})

test('a loop in one arm leaving through jump steps meets the other arm where they lead', () => {
  // 0: c = x > 0; 1: if (!c) goto 9; 2: block; 3: d = i < n; 4: if (!d) goto 7; 5: block;
  // 6: goto 3; 7: goto 8; 8: goto 11; 9: goto 10; 10: goto 11; 11: goto 12; 12: block; 13: leave.
  // The arms first share 11, a jump step; the loop leaves through 7, 8 and 11 to 12, so the
  // statement closes at 12 too, and 12 is written once.
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'x > 0')],
      [1, { kind: 'branch', condition: 0, when: 'false', target: 9 }],
      [2, block('i = 0;')],
      [3, expression(1, 'i < n')],
      [4, { kind: 'branch', condition: 1, when: 'false', target: 7 }],
      [5, block('log.push(i); i++;')],
      [6, { kind: 'jump', target: 3 }],
      [7, { kind: 'jump', target: 8 }],
      [8, { kind: 'jump', target: 11 }],
      [9, { kind: 'jump', target: 10 }],
      [10, { kind: 'jump', target: 11 }],
      [11, { kind: 'jump', target: 12 }],
      [12, block('log.push("end");')],
      [13, { kind: 'leave' }],
    ], 2),
  )
  const run = (x) =>
    runHost(statements, { params: ['x', 'n'], args: [x, 2], before: 'var log = [], i;', after: 'return log' })
  expect(run(1)).toEqual([0, 1, 'end'])
  expect(run(0)).toEqual(['end'])
  expect(text(statements).match(/log\.push\("end"\)/g)).toHaveLength(1)
})

// A loop whose update is its continue target (a `continue` two `if`s deep jumps there) and whose
// body ends in an `if` with an else: both arms reach the update by a `continue`, and the `if`
// closes at the continue target, a stop as the loop's head and end are.
test("an if whose arms both continue to the loop's update closes there", () => {
  // 0: block; 1: c = i < L.length; 2: if (!c) goto 17; 3: d = L[i]; 4: if (!d) goto 9;
  // 5: e = L[i] > 5; 6: if (!e) goto 8; 7: goto 15; 8: block; 9: f = L[i] > 1; 10: if (!f) goto 13;
  // 11: block; 12: goto 15; 13: block; 14: goto 15; 15: block (the update); 16: goto 1; 17: leave
  const { statements } = emit(
    regionModel([
      [0, block('i = 0;')],
      [1, expression(0, 'i < L.length')],
      [2, { kind: 'branch', condition: 0, when: 'false', target: 17 }],
      [3, expression(1, 'L[i]')],
      [4, { kind: 'branch', condition: 1, when: 'false', target: 9 }],
      [5, expression(2, 'L[i] > 5')],
      [6, { kind: 'branch', condition: 2, when: 'false', target: 8 }],
      [7, { kind: 'jump', target: 15 }],
      [8, block('log.push("x");')],
      [9, expression(3, 'L[i] > 1')],
      [10, { kind: 'branch', condition: 3, when: 'false', target: 13 }],
      [11, block('log.push("big");')],
      [12, { kind: 'jump', target: 15 }],
      [13, block('log.push("small");')],
      [14, { kind: 'jump', target: 15 }],
      [15, block('i++;')],
      [16, { kind: 'jump', target: 1 }],
      [17, { kind: 'leave' }],
    ], 4),
  )
  const code = text(statements)
  expect(code).toMatch(/for \(; i < L\.length; i\+\+\)/)
  expect(code.match(/i\+\+/g)).toHaveLength(1)
  expect(
    runHost(statements, {
      before: 'var i, L = [1, 0, 2, 7, 3], log = [];',
      after: 'return log',
    }),
  ).toEqual(['x', 'small', 'small', 'x', 'big', 'x', 'big'])
})

test('an arm leaving a loop beside one going on to the enclosing if\'s merge is the guard', () => {
  // `while (i < L.length) { if (L[i] === 0) a; else if (L[i] === 1) b; else { c; break; } tail;
  // if (more) d; }`: the inner test's branch arm leaves the loop, its other arm goes on to `tail`,
  // where the outer `if` closes.
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'i < L.length')],
      [1, { kind: 'branch', condition: 0, when: 'false', target: 17 }],
      [2, expression(1, 'L[i] === 0')],
      [3, { kind: 'branch', condition: 1, when: 'false', target: 6 }],
      [4, block('log.push("a");')],
      [5, { kind: 'jump', target: 12 }],
      [6, expression(2, 'L[i] === 1')],
      [7, { kind: 'branch', condition: 2, when: 'false', target: 10 }],
      [8, block('log.push("b");')],
      [9, { kind: 'jump', target: 12 }],
      [10, block('log.push("c");')],
      [11, { kind: 'jump', target: 17 }],
      [12, block('log.push("tail"); i++;')],
      [13, expression(3, 'more')],
      [14, { kind: 'branch', condition: 3, when: 'false', target: 16 }],
      [15, block('log.push("d");')],
      [16, { kind: 'jump', target: 0 }],
      [17, { kind: 'leave' }],
    ], 4),
  )
  const run = (L, more) =>
    runHost(statements, {
      params: ['L', 'more'],
      args: [L, more],
      before: 'var i = 0, log = [];',
      after: 'return log',
    })
  expect(text(statements)).not.toContain('while (true)')
  expect(run([0, 1, 2, 0], 1)).toEqual(['a', 'tail', 'd', 'b', 'tail', 'd', 'c'])
  expect(run([1, 0], 0)).toEqual(['b', 'tail', 'a', 'tail'])
})
