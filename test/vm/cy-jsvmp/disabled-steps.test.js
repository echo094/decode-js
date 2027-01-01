// Interpreters made with the steps the encoder's repository holds but no edition runs: a filler
// operation in every handler, and the numbers hoisted into variables. jsvmp.com's output has both, with
// one interpreter; here each seed gives another.
import { describe, expect, test } from 'vitest'
import { makeInterpreter } from '../../../scripts/cy-jsvmp-cells/disabled-steps.mjs'
import { encode } from '../../../scripts/cy-jsvmp-cells/encode.mjs'
import { decodeCyJsvmp } from '../../../src/vm/cy-jsvmp/decode.js'
import { encodedCell, makeCell } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { run } from './support/editions.js'

const PROGRAMS = ['nested-try', 'program-md5']
const encodeWith = (name, interpreter) =>
  encode({ source: makeCell(name, 'main_pro').source, edition: 'jiajianbian', interpreter })

// Each takes many seconds to make, so all are made at once.
const [first, shifted] = [{ seed: 1 }, { seed: 2, shifted: 0.01 }].map(
  (options) => makeInterpreter(options),
)

describe.concurrent.each([
  [1, first],
])('the interpreter of seed %i', (_, made) => {
  test(
    'has the filler and the hoisted numbers',
    async () => {
      const text = (await made)['gujia.js']
      // Every stack call of a handler has a name of its own; filler doubles their number.
      expect(text.match(/[\w$]+=[\w$]+\[[\w$]+\][,;]/g).length).toBeGreaterThan(8000)
      expect(text.match(/var [\w$]+=\d\w*;/g).length).toBeGreaterThan(20000)
    },
    3600000,
  )

  test.each(PROGRAMS)(
    '%s decodes as its plain encoding',
    async (name) => {
      const encoded = await encodeWith(name, await made)
      const plain = await encodedCell(makeCell(name, 'main_pro'))
      expect(run(encoded)).toEqual(run(plain))
      expect(decodeEncoded(encoded).output).toBe(decodeEncoded(plain).output)
    },
    3600000,
  )
})

test.concurrent(
  'hoisted numbers shifted by tests of the browser are refused',
  async () => {
    const encoded = await encodeWith('functions', await shifted)
    expect(encoded).toContain('navigator.appName')
    expect(decodeCyJsvmp(encoded).diagnostic?.code).toBe('not-cy-jsvmp')
  },
  3600000,
)
