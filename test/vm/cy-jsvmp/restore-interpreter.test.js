// Undoing what the jiamian and jiajianbian editions do to their interpreter. The decode of the corpus tests the whole;
// here are the restored form, and what is refused rather than guessed.
import { beforeAll, describe, expect, test } from 'vitest'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { removeAddedDebuggers } from '../../../src/vm/cy-jsvmp/interpreter/debugger-statements.js'
import { restoreInterpreter } from '../../../src/vm/cy-jsvmp/interpreter/restore-interpreter.js'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { decodeCyJsvmp } from '../../../src/vm/cy-jsvmp/decode.js'
import { encodedCell, makeCell } from './support/cells.js'
import { interpreterOf } from './support/decode.js'
import { parseScript } from './support/variants.js'

let encoded
let shipped
beforeAll(async () => {
  encoded = await encodedCell(makeCell('functions', 'jiamian'))
  shipped = await encodedCell(makeCell('functions', 'jiajianbian'))
}, 60000)

const text = (ast) => generate(ast).code

test('a file of the plain edition is left as it is', async () => {
  const plain = parseScript(await encodedCell(makeCell('functions', 'main_pro')))
  const before = text(plain)
  restoreInterpreter(plain)
  expect(text(plain)).toBe(before)
})

test('every number has the operation the plain interpreter has, thirty times each', async () => {
  const counted = (operations) => {
    const counts = new Map()
    for (const operation of operations.values()) {
      // The register a caught error goes through has another name in each interpreter.
      const key = JSON.stringify(operation && { ...operation, register: undefined })
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }
  const plain = await encodedCell(makeCell('functions', 'main_pro'))
  const expected = counted(readHandlers(interpreterOf(plain)))
  // What the plain interpreter alone has: the shared code, with a marker for the closures created there, and
  // an assignment that leaves its value.
  const marked = 'cbbiyhh.online'
  const createdTo = (marker) => JSON.stringify({ kind: 'create-closures', operands: 0, marker })
  expect(expected.delete(createdTo(marked))).toBe(true)
  expected.set(createdTo(undefined), 1)
  const shared = /save-caller|enter-shared|drop-arguments|restore-caller|take-parameter|task|switching|collect-arguments/
  for (const key of [...expected.keys()]) if (shared.test(key)) expected.delete(key)
  expected.delete('null')
  expected.delete(JSON.stringify({ kind: 'assign', leaves: 'value', operands: 0 }))
  const thirtyOfEach = () =>
    new Map([...expected].map(([key, count]) => [key, 30 * count]).sort())
  const foundIn = (file) =>
    new Map([...counted(readHandlers(interpreterOf(file)))].sort())
  expect(foundIn(encoded)).toEqual(thirtyOfEach())
  // The interpreter shipped obfuscated has no **.
  expect(expected.delete(JSON.stringify({ kind: 'binary', operator: '**', operands: 0 }))).toBe(true)
  expect(foundIn(shipped)).toEqual(thirtyOfEach())
})

test.each(['jiamian', 'jiajianbian'])('nothing of the disguise of %s is left', (edition) => {
  const tree = parseScript(edition === 'jiamian' ? encoded : shipped)
  restoreInterpreter(tree)
  const restored = text(tree)
  expect(restored).not.toMatch(/cbb0000|zzhans|cshduei|indexOf|\.c[fF]\(|\.Cf|CFf/)
  let conditional = 0
  t.traverseFast(tree, (node) => {
    if (t.isConditionalExpression(node)) conditional += 1
  })
  expect(conditional).toBe(0)
  // The tree is what a parse of its own text gives.
  expect(text(parseScript(restored))).toBe(restored)
})

const debuggersIn = (tree) => {
  let count = 0
  t.traverseFast(tree, (node) => {
    if (t.isDebuggerStatement(node)) count += 1
  })
  return count
}

test('only the added debugger statements go: the handlers of the operation keep theirs', () => {
  const tree = parseScript(shipped)
  expect(debuggersIn(tree)).toBeGreaterThan(30)
  restoreInterpreter(tree)
  expect(debuggersIn(tree)).toBe(30)
})

test('debugger statements that are not in every branch were not added by the encoder', () => {
  const branches = 'if (a) { debugger; b() } else { debugger; c() }'
  const kept = (source) => {
    const tree = parseScript(source)
    removeAddedDebuggers(tree)
    return debuggersIn(tree)
  }
  expect(kept(branches)).toBe(0)
  expect(kept(`${branches} if (d) { e() }`)).toBe(2)
  expect(kept(`${branches} if (d) debugger; while (e) { debugger }`)).toBe(2)
  expect(kept('if (a) { debugger; debugger }')).toBe(1)
})

describe('refused', () => {
  const codeOf = (source) => decodeCyJsvmp(source).diagnostic?.code
  const changed = (from, to) => {
    expect(encoded.split(from).length).toBeGreaterThan(1)
    return encoded.replace(from, to)
  }
  test('a statement beside the program', () => {
    expect(codeOf(`${encoded}\nconsole.log(1)`)).toBe('not-cy-jsvmp')
    expect(codeOf(`console.log(1);${encoded}`)).toBe('not-cy-jsvmp')
    expect(codeOf(`function unused() {}${encoded}`)).toBe('not-cy-jsvmp')
  })
  test('another property copied in place of fetch', () => {
    const boot = 'window._fetch=window.fetch;'
    expect(shipped).toContain(boot)
    for (const other of ['window._fetch=window.name;', 'window.kept=window.fetch;'])
      expect(codeOf(shipped.replace(boot, other))).toBe('not-cy-jsvmp')
    expect(codeOf(shipped)).toBeUndefined()
  })
  // A number listed beside the others runs the handler its comparisons lead to, as two numbers of a
  // compressed file may.
  test('a guard that leaves a number out, not one that lists another', () => {
    expect(codeOf(changed(/\[null,\d+,/, '[null,'))).toBe('unknown-operation')
    expect(codeOf(changed('[null,', '[null,100001,'))).toBeUndefined()
  })
  test('a tree that sends two numbers to one handler', () => {
    const [, bound] = encoded.match(/s_cbb<(\d+)\?/)
    expect(codeOf(changed(`s_cbb<${bound}?`, 's_cbb<0?'))).toBe('unknown-operation')
  })
  test('a stack class whose methods do the same', () => {
    const shift = changed('while(!![]){if(g===', 'if(!![]){if(g===').replace('break}sc=', '}sc=')
    expect(codeOf(shift)).toBe('unknown-operation')
  })
  test('a pop that is given a value', () => {
    const pop = changed(/cbb(\d+)\(a5\)/, 'cbb$1(f())')
    expect(codeOf(pop)).toBe('unknown-operation')
  })
})
