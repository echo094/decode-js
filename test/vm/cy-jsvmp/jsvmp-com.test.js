// Output of the closed service jsvmp.com, kept as it was delivered in December 2026: an interpreter of
// cy_jsvmp's make under layers of the service's own. Its encoder cannot be run here.
import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, test } from 'vitest'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { decodeCyJsvmp } from '../../../src/vm/cy-jsvmp/decode.js'
import { runOracle } from '../jsconfuser-vm/support/oracle-runner.js'
import { interpreterOf } from './support/decode.js'

const read = (name, file) =>
  fs.readFileSync(new URL(`./jsvmp-com/${name}/${file}.js`, import.meta.url), 'utf8')

const printed = (program) => {
  const lines = []
  vm.runInNewContext(program, { console: { log: (...values) => lines.push(values) } })
  return JSON.stringify(lines)
}

const hello = read('hello', 'encoded')
const changed = (from, to) => {
  expect(hello).toContain(from)
  return hello.replaceAll(from, to)
}

test('a call decodes to its source', () => {
  expect(decodeCyJsvmp(hello).result.output).toBe(read('hello', 'source').trim())
})

// `uglifyjs --compress --mangle` of the file above, kept because the minifier needs minutes for it.
test('a compressed file decodes to the same source', () => {
  const { result } = decodeCyJsvmp(read('hello', 'compressed'))
  expect(result?.output).toBe(read('hello', 'source').trim())
})

test('a program of several statements behaves as its source', () => {
  const { output } = decodeCyJsvmp(read('mixed', 'encoded')).result
  expect(printed(output)).toBe(printed(read('mixed', 'source')))
  expect(output).toMatch(/for \((\w+) = 0; \1 < 5; \1\+\+\) \{\s*if \(\1 % 2 === 0\)/)
  expect(output).toMatch(/try \{\s*throw new Error\("marker-err"\)/)
})

// The service's compiler discards the value of every statement, so the read after a store is not the
// start of the next statement.
test('an addition of one to a string is no update', () => {
  const run = (program) => runOracle(program, {}, { ordinaryGlobal: true })
  const { output } = decodeCyJsvmp(read('additions', 'encoded')).result
  expect(output).not.toContain('++')
  expect(run(output)).toEqual(run(read('additions', 'source')))
})

test('without the decoys every operation has thirty handlers', () => {
  const counts = new Map()
  for (const operation of readHandlers(interpreterOf(hello)).values()) {
    const key = JSON.stringify(operation)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  expect(counts.has('null')).toBe(false)
  // Three operations have a second one that does the same.
  expect([...counts.values()].sort()).toEqual([...Array(55).fill(30), 60, 60, 60])
})

test("the service's names are not looked at", () => {
  const renamed = changed('constantPool', 'renamed_pool')
    .replaceAll('changlc', 'renamed_table')
    .replaceAll(/\bsf\b/g, 'renamed_method')
  expect(decodeCyJsvmp(renamed).result.output).toBe(decodeCyJsvmp(hello).result.output)
})

test('tables declared under the names the interpreter reads decode alike', () => {
  const [, table] = hello.match(/var (\w+)=\{"awjsvmp/)
  const [, pool] = hello.match(/var (\w+)=\w+\.map\(/)
  const declared = changed(table, 'changlc').replaceAll(pool, 'constantPool')
  expect(decodeCyJsvmp(declared).result.output).toBe(decodeCyJsvmp(hello).result.output)
})

describe('refused', () => {
  const codeOf = (source) => decodeCyJsvmp(source).diagnostic?.code
  test('a second table the interpreter could mean', () => {
    expect(codeOf(`var other = {"awjsvmp_yhh_fun0":{}};${hello}`)).toBe('not-cy-jsvmp')
  })
  test('a statement beside the program', () => {
    expect(codeOf(`${hello}\nconsole.log(1)`)).toBe('not-cy-jsvmp')
  })
  test('a hoisted number that is written', () => {
    expect(codeOf(changed('offnew=RPr;', 'offnew=RPr;RPr=5;'))).toBe('not-cy-jsvmp')
  })
})
