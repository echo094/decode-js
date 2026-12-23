import { test, expect } from 'vitest'
import { dominators } from '../../../../../src/vm/switch/statements/graph.js'

const edges = (rows) =>
  new Map(
    rows.map(([id, targets]) => [id, targets.map((target) => ({ target }))]),
  )

test('dominance, depth and the immediate dominator come from one tree', () => {
  // 0 -> 1 | 2 -> 3 -> 4 -> 3 (a loop) | 5: the diamond's arms dominate nothing past it.
  const adjacency = edges([
    [0, [1, 2]],
    [1, [3]],
    [2, [3]],
    [3, [4]],
    [4, [3, 5]],
    [5, []],
  ])
  const { dom } = dominators([0, 1, 2, 3, 4, 5], 0, adjacency)
  expect([0, 1, 2, 3, 4, 5].map((id) => dom.immediate(id))).toEqual([
    null,
    0,
    0,
    0,
    3,
    4,
  ])
  expect([0, 1, 2, 3, 4, 5].map((id) => dom.depth(id))).toEqual([
    1, 2, 2, 2, 3, 4,
  ])
  expect(dom.dominates(3, 5)).toBe(true)
  expect(dom.dominates(5, 5)).toBe(true)
  expect(dom.dominates(1, 3)).toBe(false)
  expect(dom.dominates(4, 3)).toBe(false)
  expect(dom.dominates(0, 9)).toBe(false)
})

test('dominance is read over the blocks given, from the entry given', () => {
  // Over {1, 3, 4} entered at 1, the edge 2 -> 3 is outside: 1 dominates 3 there.
  const adjacency = edges([
    [0, [1, 2]],
    [1, [3]],
    [2, [3]],
    [3, [4]],
    [4, []],
  ])
  const { dom, predecessors } = dominators([1, 3, 4], 1, adjacency)
  expect(dom.dominates(1, 3)).toBe(true)
  expect(dom.immediate(4)).toBe(3)
  expect(dom.dominates(2, 3)).toBe(false)
  expect(predecessors.get(3)).toEqual([1, 2])
})

test('a straight run as deep as its blocks is solved without a set per block', () => {
  // One block per case makes straight code a dominator chain as deep as the run; a set of every
  // block's dominators would hold the square of its length.
  const length = 20000
  const adjacency = edges(
    Array.from({ length }, (_, id) => [id, id + 1 < length ? [id + 1] : []]),
  )
  const ids = [...adjacency.keys()]
  const { dom } = dominators(ids, 0, adjacency)
  expect(dom.depth(length - 1)).toBe(length)
  expect(dom.dominates(0, length - 1)).toBe(true)
  expect(dom.dominates(length - 1, 0)).toBe(false)
  expect(dom.immediate(length - 1)).toBe(length - 2)
}, 5000)
