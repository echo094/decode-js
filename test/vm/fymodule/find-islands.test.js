// Finding the bytecode islands: hand-written islands in the fymodule template (a bytecode fill, an
// interpreter fetching four words per instruction, the island an IIFE in a flattened case). An
// island is found by its interpreter's fetch; reads that are no fetch, and fetches with no fill
// or a shared array, are no island.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { findIslands } from '../../../src/vm/fymodule/islands/find-islands.js'

const find = (source) => findIslands(parse(source, { sourceType: 'script' }))

// One island in case 3 of a host switch; `fetch` is the interpreter's fetch, `fill` the bytecode.
const island = ({
  fetch,
  fill = '(y = []).push(1, 2, 0, 0, 0, 0, 0, 0);',
  hold = 'var z = y;',
}) => `
function host(S) {
  switch (S) {
    case 3:
      !function () {
        function F(h) {
          var U, Q, x, O, N, f, r = [];
          while (h < z.length / 4) {
            ${fetch}
            r[x] = Q + O + N;
            h += 1;
          }
          return r;
        }
        var y;
        ${fill}
        ${hold}
        F(0);
      }();
      break;
  }
}`

const fetchForms = {
  'the index assigned in place':
    'Q = z[U = 4 * h]; x = z[U + 1]; O = z[U + 2]; N = z[U + 3];',
  'operands through index names':
    'Q = z[U = 4 * h]; f = U + 1; x = z[f]; O = z[f = U + 2]; N = z[f = U + 3];',
  'the scale written last':
    'U = h * 4; Q = z[U]; x = z[U + 1]; O = z[U + 2]; N = z[U + 3];',
}

for (const [name, fetch] of Object.entries(fetchForms))
  test(`an island is found by its fetch: ${name}`, () => {
    const { islands, refusals } = find(island({ fetch }))
    expect(refusals).toEqual([])
    expect(islands).toHaveLength(1)
    const [found] = islands
    expect(found.interpreter.id.name).toBe('F')
    expect(found.bytecode).toBe('z')
    expect(found.fill.words).toHaveLength(8)
    expect(generate(found.hostCase.test).code).toBe('3')
  })

test('the fill may end a sequence of other writes', () => {
  const { islands } = find(
    island({
      fetch: fetchForms['the index assigned in place'],
      fill: 'f = -1, (y = []).push(1, 2, 0, f, 0, 0, 0, 0);',
    }),
  )
  expect(islands.map((i) => i.fill.words.length)).toEqual([8])
})

test('reads of fewer than four words per base are no fetch', () => {
  const { islands, refusals } = find(
    island({ fetch: 'Q = z[U = 4 * h]; x = z[U + 1]; O = z[U + 2]; N = 0;' }),
  )
  expect(islands).toEqual([])
  expect(refusals).toEqual([])
})

test('an index set only on one branch does not resolve', () => {
  const { islands } = find(
    island({
      fetch:
        'Q = z[U = 4 * h]; h > 0 ? f = U + 1 : 0; x = z[f]; O = z[U + 2]; N = z[U + 3];',
    }),
  )
  expect(islands).toEqual([])
})

test('a base not scaled by four is no fetch', () => {
  const { islands } = find(
    island({
      fetch: 'Q = z[U = 3 * h]; x = z[U + 1]; O = z[U + 2]; N = z[U + 3];',
    }),
  )
  expect(islands).toEqual([])
})

test('an array the function declares itself is no bytecode', () => {
  const source = `function own(h) {
    var z = [1, 2, 3, 4], U, Q, x, O, N;
    Q = z[U = 4 * h]; x = z[U + 1]; O = z[U + 2]; N = z[U + 3];
    return Q + x + O + N;
  }`
  expect(find(source)).toEqual({ islands: [], refusals: [] })
})

test('a fetch whose array has no fill is refused', () => {
  const { islands, refusals } = find(
    island({
      fetch: fetchForms['the index assigned in place'],
      fill: 'y = [1, 2, 0, 0];',
    }),
  )
  expect(islands).toEqual([])
  expect(refusals.map((r) => r.code)).toEqual(['island-no-fill'])
})

test('two functions fetching from one array are refused', () => {
  const fetch = fetchForms['the index assigned in place']
  const source = island({ fetch }).replace(
    'var y;',
    `function G(h) { var U, Q, x, O, N; ${fetch} return Q + x + O + N; }
        var y;`,
  )
  const { islands, refusals } = find(source)
  expect(islands).toEqual([])
  expect(refusals.map((r) => r.code)).toEqual([
    'island-shared-bytecode',
    'island-shared-bytecode',
  ])
})
