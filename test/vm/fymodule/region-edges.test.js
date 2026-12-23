// The flag folds' edges (`region-edges.js`) over a frame's cases: the backend's control edges, a
// handler route included, and a register as the variable.
import { test, expect } from 'vitest'
import { parse, parseExpression } from '@babel/parser'
import {
  CaseEdges,
  UNKNOWN,
  after,
} from '../../../src/vm/fymodule/flag-folds/region-edges.js'

const fn = { id: 0, startPc: 0, regCount: 6, paramCount: 0, captureCount: 0 }
const literal = (destination, value) => ({
  kind: 'assign',
  destination,
  value: { kind: 'literal', value },
})
const block = (code) => ({
  kind: 'js-block',
  statements: parse(code).program.body,
})
const expression = (destination, code) => ({
  kind: 'assign',
  destination,
  value: { kind: 'expression', node: parseExpression(code) },
})
const call = (destination, callee) => ({
  kind: 'call',
  mode: 'apply',
  destination,
  callee,
  receiver: { kind: 'none' },
  arguments: { kind: 'fixed', registers: [] },
})

// `F = 0; r2 = 1; r3 = 7; try { F = 1, h(), F = 0; r5 = 2; r0 = g(); } catch (r3) { h(); } r1 = F; …`. The solver
// gives the catch an edge from its setup and from each case of the try body that may throw.
function tryFrame() {
  const operations = [
    block('F = 0;'), // 0
    literal(2, 1), // 1
    literal(3, 7), // 2
    { kind: 'catch-setup', target: 9, exceptionRegister: 3 }, // 3
    block('F = 1, h(), F = 0;'), // 4
    literal(5, 2), // 5
    expression(4, 'g'), // 6
    call(0, 4), // 7
    { kind: 'handler-pop' }, // 8
    block('h();'), // 9 (the catch body; the try body falls into it here only through 10)
    expression(1, 'F'), // 10
    { kind: 'return', source: 1 }, // 11
  ]
  const cases = operations.map((operation, pc) => ({
    pc,
    nextPc: pc + 1,
    operation,
  }))
  // The try body's end jumps past the catch body.
  cases[8].nextPc = 12
  cases.push({ pc: 12, nextPc: 13, operation: { kind: 'jump', target: 10 } })
  return cases
}

test('a handler route carries a value only where the throwing case leaves it as it was', () => {
  const edges = new CaseEdges(fn, tryFrame())
  // r2 is 1 on every route into the catch body: it sees 1.
  expect(edges.valuesBefore({ register: 2 }).get(9)).toBe(1)
  // r5 is written in the try body, after the setup's route: the catch body cannot know it.
  expect(edges.valuesBefore({ register: 5 }).get(9)).toBe(UNKNOWN)
  expect(edges.valuesBefore({ register: 5 }).get(6)).toBe(2)
  // F is 0 into and out of `F = 1, h(), F = 0;`, but a throw in `h()` leaves it 1: the catch body
  // cannot know F; after the block, F is 0.
  expect(edges.valuesBefore({ name: 'F' }).get(9)).toBe(UNKNOWN)
  expect(edges.valuesBefore({ name: 'F' }).get(5)).toBe(0)
  // The route writes the caught value into r3.
  expect(edges.valuesBefore({ register: 3 }).get(9)).toBe(UNKNOWN)
  expect(edges.valuesBefore({ register: 3 }).get(8)).toBe(7)
})

test('a register is known after an assign of a number, unknown after any other write', () => {
  const edges = new CaseEdges(fn, tryFrame())
  // From a known 9: a number assigned replaces it, a value read or a call's result loses it, a case
  // writing another register keeps it.
  const r4 = { register: 4 }
  expect(after(literal(4, 3), r4, 9)).toBe(3)
  expect(after(expression(4, 'g'), r4, 9)).toBe(UNKNOWN)
  expect(after(call(4, 0), r4, 9)).toBe(UNKNOWN)
  expect(after(call(0, 4), r4, 9)).toBe(9)
  const r2 = edges.valuesBefore({ register: 2 })
  expect(r2.get(1)).toBe(UNKNOWN)
  expect(r2.get(2)).toBe(1)
  expect(r2.get(10)).toBe(1)
})

test("a call's continuation is an edge a fold can retarget through a jump", () => {
  const cases = tryFrame()
  const edges = new CaseEdges(fn, cases)
  const into = edges.edgesInto(8)
  expect(into.map(({ from }) => from?.pc)).toEqual([7])
  const added = into[0].retarget(10)
  expect(added.operation).toEqual({ kind: 'jump', target: 10 })
  expect(cases[7].nextPc).toBe(added.pc)
  // The catch-setup's handler target is a route, no edge a fold retargets.
  expect(edges.edgesInto(9).map(({ from }) => from?.pc)).toEqual([])
})
