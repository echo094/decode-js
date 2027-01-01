import { describe, expect, test } from 'vitest'
import { runOracle } from '../../jsconfuser-vm/support/oracle-runner.js'
import { encodedCell, makeCell } from './cells.js'
import { decodeEncoded } from './decode.js'
import { renamedJiamian } from './variants.js'

// The two editions that obfuscate their interpreter share one compiler, which differs from the plain
// edition's in few places, so their decodes are held to the text the plain encoding gives.

export const run = (program) => runOracle(program, {}, { ordinaryGlobal: true })

const encodings = (name, edition, seed = 0) =>
  Promise.all([
    encodedCell(makeCell(name, 'main_pro')),
    encodedCell(makeCell(name, edition, seed)),
  ])

// The programs whose encoding behaves differently from the plain one, with what the compiler does.
const BEHAVES_APART = {
  'differs-finally-exits': 'a return in a try ends only its range',
  'differs-operators': '** has its operands in order',
  'differs-shared-parameters': 'a cbb_ function is an ordinary one',
  'differs-shared-tasks': 'cbb_prg is an ordinary function',
}

/**
 * Declares the tests of one edition: `compared` are the programs held to their plain encoding. `behavesApart`
 * names those that only this edition runs differently from the plain one, each with the reason.
 */
export function testEdition(edition, compared, behavesApart = {}) {
  const different = { ...BEHAVES_APART, ...behavesApart }

  describe.concurrent('a program behaves as recorded and decodes as its plain encoding', () => {
    test.each(compared)('%s', async (name) => {
      const [plain, encoded] = await encodings(name, edition)
      expect(decodeEncoded(encoded).output).toBe(decodeEncoded(plain).output)
      const same = JSON.stringify(run(encoded)) === JSON.stringify(run(plain))
      expect(same).toBe(!(name in different))
    })
  })

  test.each([
    ['program-md5', 1],
    ['nested-try', 2],
    ['differs-default-parameters', 3],
  ])('%s with other numbers, names and keys decodes alike', async (name, seed) => {
    const [plain, encoded] = await encodings(name, edition, seed)
    const { output } = decodeEncoded(plain)
    expect(decodeEncoded(encoded).output).toBe(output)
    expect(decodeEncoded(renamedJiamian(encoded)).output).toBe(output)
  })

  test('a function named cbb_ in another is an ordinary one', async () => {
    const cell = makeCell('differs-shared-nested', edition)
    const { output } = decodeEncoded(await encodedCell(cell))
    expect(run(output)).toEqual(run(cell.source))
  })

  test('a continue past the update of a for is a continue of a while', async () => {
    const cell = makeCell('differs-continue-in-for', edition)
    const { output } = decodeEncoded(await encodedCell(cell))
    expect(output).toMatch(/while \(\w+ < 5\) \{/)
    expect(output).toMatch(/\w+\+\+;\s*\}/)
  })

  test('a BigInt is a failed encoding', async () => {
    await expect(encodedCell(makeCell('differs-literals', edition))).rejects.toThrow(
      'skipped unsupported syntax',
    )
  })
}
