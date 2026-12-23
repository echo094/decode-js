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

test('an exit before the region ends keeps its labeled block', () => {
  // 0: c = stop; 1: if (c) goto 4 (leave); 2: block; 3: leave at the end; 4: leave
  const { statements } = emit(
    regionModel([
      [0, expression(0, 'stop')],
      [1, { kind: 'branch', condition: 0, when: 'true', target: 4 }],
      [2, block('log.push("ran");')],
      [3, block('log.push("end");'), 5],
      [5, { kind: 'leave' }],
      [4, block('log.push("stopped");'), 6],
      [6, { kind: 'leave' }],
    ], 1),
  )
  const run = (stop) =>
    runHost(statements, {
      params: ['stop'],
      args: [stop],
      before: 'var log = [];',
      after: 'log.push("after"); return log',
    })
  expect(run(false)).toEqual(['ran', 'end', 'after'])
  expect(run(true)).toEqual(['stopped', 'after'])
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
