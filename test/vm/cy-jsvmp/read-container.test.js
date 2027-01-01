// Finding the interpreter and reading the program's data: on every program of the corpus, on the
// same programs renamed, and on inputs that are not one encoded program.
import { describe, expect, test } from 'vitest'
import { findInterpreter } from '../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readContainer } from '../../../src/vm/cy-jsvmp/source/read-container.js'
import { encodedCell, makeCell, sourceNames } from './support/cells.js'
import { parseScript, renamed } from './support/variants.js'

const read = (source) => readContainer(findInterpreter(parseScript(source)))

// The encoder writes its data with JSON.stringify on the file's second line, so the test reads it as
// JSON: a reading that shares nothing with the decoder's.
function writtenData(encoded) {
  const line = encoded.split('\n')[1]
  const [, shared, pool, functions] = line.match(
    /var codeOfmyfun = (\[.*?\]);var constantPool = (\[.*\]); var changlc = (\{.*\});$/,
  )
  const [sharedCode, ...rest] = [shared, pool, functions].map((text) => JSON.parse(text))
  return { sharedCode, pool: rest[0], functions: rest[1] }
}

// Refused: one cbb_ function inside another.
const refused = new Set(['differs-shared-nested'])
const programs = sourceNames.filter((name) => !refused.has(name))

describe.concurrent('every program of the corpus', () => {
  for (const name of programs)
    test(name, async () => {
      const encoded = await encodedCell(makeCell(name, 'main_pro'))
      const container = read(encoded)
      const written = writtenData(encoded)
      expect(container.pool).toEqual(written.pool)
      expect(container.entry).toBe('awcbb_yhh_fun0')
      expect([...container.functions.keys()].sort()).toEqual(
        Object.keys(written.functions).sort(),
      )
      // The parts of the shared code, in the order the functions start in, are all of it.
      const parts = []
      for (const [key, { names, code, shared }] of container.functions) {
        const { variablePool, zhili, af } = written.functions[key]
        expect(shared).toBe(zhili === undefined)
        if (shared) parts.push([af, code])
        else expect(code).toEqual(zhili)
        expect(
          Object.fromEntries(names.map((n) => [n.name, n.closure])),
        ).toEqual(variablePool)
      }
      parts.sort(([a], [b]) => a - b)
      expect(parts.flatMap(([, code]) => code)).toEqual(written.sharedCode)
      expect(read(renamed(encoded))).toEqual(container)
    })
})

test('a nested function names the function that creates it', async () => {
  const { functions } = read(await encodedCell(makeCell('closures', 'main_pro')))
  const parents = [...functions.values()].map(({ parent }) => parent)
  expect(parents[0]).toBe(null)
  const depth = (key) =>
    key === null ? 0 : 1 + depth(functions.get(key).parent)
  expect(Math.max(...[...functions.keys()].map(depth))).toBe(4)
})

describe('refusals', () => {
  const refusal = (source) => {
    try {
      read(source)
    } catch (error) {
      return error.code
    }
    return null
  }
  const cell = () => encodedCell(makeCell('functions', 'main_pro'))

  test('an ordinary program, one with a switch in a loop included', () => {
    expect(refusal('var a = 1;')).toBe('not-cy-jsvmp')
    expect(
      refusal('function f(x) { while (x) switch (x--) { case 1: g(); } }'),
    ).toBe('not-cy-jsvmp')
  })
  test('two encoded programs in one statement', async () => {
    const encoded = await cell()
    expect(refusal(`(function () { ${encoded};\n${encoded} })()`)).toBe(
      'not-cy-jsvmp',
    )
  })
  test('code beside the encoded program', async () => {
    expect(refusal(`${await cell()};\nafter()`)).toBe('not-cy-jsvmp')
  })
  test('a cbb_ function inside another', async () => {
    const encoded = await encodedCell(
      makeCell('differs-shared-nested', 'main_pro'),
    )
    expect(refusal(encoded)).toBe('shared-code')
  })
  test('a cbb_ function that nothing creates', async () => {
    const encoded = await encodedCell(makeCell('shared-try', 'main_pro'))
    const name = /"(cbb_\w+)":"awcbb_yhh_fun1"/
    expect(encoded).toMatch(name)
    expect(refusal(encoded.replace(name, '"$1":null'))).toBe('shared-code')
  })
  test('a function table or pool that is computed', async () => {
    const encoded = await cell()
    const damage = (from, to) => {
      expect(encoded.split(from)).toHaveLength(2)
      return refusal(encoded.replace(from, to))
    }
    expect(damage('var changlc = {', 'var changlc = 0 || {')).toBe(
      'unread-container',
    )
    expect(damage('var constantPool = [', 'var constantPool = 0 || [')).toBe(
      'unread-container',
    )
    expect(damage('var constantPool = [', 'var constantPool = [f(),')).toBe(
      'unread-container',
    )
  })
})
