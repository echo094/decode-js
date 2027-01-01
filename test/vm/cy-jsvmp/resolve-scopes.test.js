// Which variable each name of the code is, on the corpus's program of nested functions.
import { expect, test } from 'vitest'
import { encodedCell, makeCell } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'

test('a variable used two functions further in is captured by every function between', async () => {
  const cell = makeCell('captures', 'main_pro')
  const { scopes } = decodeEncoded(await encodedCell(cell))
  // `deep(p)` holds a function that holds one that uses `p`, twice, and holds one that uses it.
  const [root, deep, outer, middle, inner] = [...scopes.values()]
  expect(root.captures).toEqual([])
  expect(deep.captures).toEqual([])
  const [p] = outer.captures
  expect(p.owner).toBe(deep.key)
  for (const { captures } of [outer, middle, inner])
    expect(captures).toEqual([p])
  expect(middle.variables.get(p.name)).toEqual({ kind: 'capture', index: 0 })
  expect(root.variables.get('window')).toEqual({
    kind: 'global',
    name: 'window',
  })
})
