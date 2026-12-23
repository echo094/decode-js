import { test, expect } from 'vitest'
import { solveControl } from '../../../../src/vm/switch/model/control.js'
import { casesOf } from './models.js'

const literal = (destination, value) => ({
  kind: 'assign',
  destination,
  value: { kind: 'literal', value },
})

const solve = (model) =>
  solveControl(
    model.functions.functions[0],
    model.instructionsByFunction.get(0),
  )

const distinctSets = (reaching) => new Set([...reaching.values()].flat()).size

test('a register set is shared by every case it reaches unchanged', () => {
  // Each case writes one register: a case's in-state differs from the one before it in one set,
  // so the sets number about the cases plus the registers, never their product.
  const registers = 300
  const cases = 600
  const model = casesOf(
    [
      ...Array.from({ length: cases }, (_, pc) => literal(pc % registers, pc)),
      { kind: 'return', source: 0 },
    ],
    registers,
  )
  const { reachingDefinitions } = solve(model)
  expect(reachingDefinitions.get(cases)[0]).toEqual(
    new Set([String(cases - registers)]),
  )
  expect(distinctSets(reachingDefinitions)).toBeLessThanOrEqual(
    cases + registers + 1,
  )
})

test('a set grown at a merge is shared past it, not copied at each case', () => {
  // `if (C) r1 = 1;` then a run of writes to r2: the merge first takes r1's entry set from the
  // branch, then the arm's write. The cases after it, already solved, take the merged set itself.
  const tail = 200
  const operations = [
    { kind: 'global-read', destination: 0, name: 'C' },
    { kind: 'branch', condition: 0, when: 'false', target: 3 },
    literal(1, 1),
    ...Array.from({ length: tail }, (_, index) => literal(2, index)),
    { kind: 'return', source: 1 },
  ]
  const { reachingDefinitions } = solve(casesOf(operations, 3))
  const merged = reachingDefinitions.get(3)[1]
  expect([...merged]).toEqual(['entry:1', '2'])
  const after = Array.from(
    { length: tail },
    (_, index) => reachingDefinitions.get(4 + index)[1],
  )
  expect(after.every((set) => set === merged)).toBe(true)
})
