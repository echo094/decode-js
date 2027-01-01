// Programs encoded by the edition that ships an interpreter obfuscated beforehand.
import { expect, test } from 'vitest'
import { encode } from '../../../scripts/cy-jsvmp-cells/encode.mjs'
import { encodedCell, makeCell, telling } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { testEdition } from './support/editions.js'

// Its continue is tested apart, in testEdition.
const compared = telling.filter((name) => name !== 'differs-continue-in-for')
testEdition('jiajianbian', compared, {
  'differs-postfix-in-expression': 'the error message names the renamed variable of the interpreter',
})

test('** stops the encoder', async () => {
  await expect(encodedCell(makeCell('differs-operators', 'jiajianbian'))).rejects.toThrow(
    'Encoder failed',
  )
})

// The shared backend writes no statement for the operation, so the text does not show them.
test("the program's own debugger statements reach the backend", async () => {
  const source = `
    function f(a) { if (a) { debugger; return 1 } else { debugger } debugger; return 2 }
    debugger
    window.TEST_OUTPUT = [f(true), f(false)]`
  const [plain, encoded] = await Promise.all(
    ['main_pro', 'jiajianbian'].map(async (edition) =>
      decodeEncoded(await encode({ source, edition })),
    ),
  )
  const text = JSON.stringify(encoded.model, (_, value) =>
    value instanceof Map ? [...value] : value,
  )
  expect(text.match(/"kind":"debugger"/g)).toHaveLength(4)
  expect(encoded.output).toBe(plain.output)
})
