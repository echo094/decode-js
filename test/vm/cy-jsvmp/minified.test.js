// Encoded programs a minifier went over, which the encoder's README recommends: `uglifyjs --mangle` and
// `uglifyjs --compress --mangle`. Compression rewrites the interpreter's statements, not the bytecode, so
// each decodes to the text of its encoding as it was.
import { describe, expect, test } from 'vitest'
import { generate } from '@babel/generator'
import { minify } from 'uglify-js'
import { restoreSpelling } from '../../../src/vm/cy-jsvmp/interpreter/plain-spelling.js'
import { splitExpressions } from '../../../src/vm/cy-jsvmp/interpreter/split-expressions.js'
import { decodeCyJsvmp } from '../../../src/vm/cy-jsvmp/decode.js'
import { encodedCell, makeCell, telling } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { parseScript } from './support/variants.js'

function minified(encoded, options = {}) {
  const { code, error } = minify(encoded, options)
  if (error) throw error
  return code
}

describe.concurrent(
  'a compressed file of the plain edition decodes alike',
  () => {
    test.each(telling)(
      '%s',
      async (name) => {
        const encoded = await encodedCell(makeCell(name, 'main_pro'))
        const { output } = decodeEncoded(encoded)
        expect(decodeEncoded(minified(encoded)).output).toBe(output)
      },
      3600000,
    )
  },
)

describe.concurrent.each(['jiamian', 'jiajianbian'])(
  'a compressed file of %s',
  (edition) => {
    test.each(['nested-try'])(
      '%s',
      async (name) => {
        const encoded = await encodedCell(makeCell(name, edition))
        const { output } = decodeEncoded(encoded)
        expect(decodeEncoded(minified(encoded)).output).toBe(output)
      },
      3600000,
    )
  },
)

describe('other settings of the minifier', () => {
  const decodeWith = async (options) => {
    const encoded = await encodedCell(makeCell('nested-try', 'main_pro'))
    const plain = decodeEncoded(encoded).output
    const result = decodeCyJsvmp(minified(encoded, options))
    return { plain, result }
  }
  test.each([
    ['names kept', { mangle: false }],
    ['names only', { compress: false }],
    ['several passes', { compress: { passes: 3 } }],
    ['functions first', { compress: { hoist_funs: true } }],
    ['comparisons kept', { compress: { comparisons: false } }],
    [
      'one statement each',
      { compress: { sequences: false, conditionals: false } },
    ],
    // A handler's own `let` gets the name of the number the `switch` tests.
    ['variables kept', { compress: { reduce_vars: false } }],
  ])(
    '%s',
    async (_, options) => {
      const { plain, result } = await decodeWith(options)
      expect(result.result?.output).toBe(plain)
    },
    3600000,
  )
  // The name of a function expression is its own, and terser gives it the name of a variable around it.
  test(
    'an interpreter with the name of a variable around it',
    async () => {
      const encoded = await encodedCell(makeCell('nested-try', 'main_pro'))
      const compressed = minified(encoded, { mangle: false })
      expect(compressed).toContain('function cbb_jsvmp(')
      const clashing = compressed.replaceAll('cbb_jsvmp', 'cywindow')
      expect(decodeCyJsvmp(clashing).result?.output).toBe(
        decodeEncoded(encoded).output,
      )
    },
    3600000,
  )
  test(
    'variables declared first are refused, a gap',
    async () => {
      const { result } = await decodeWith({ compress: { hoist_vars: true } })
      expect(result.diagnostic.code).toBe('unread-container')
    },
    3600000,
  )
})

describe('statements written as expressions', () => {
  const split = (source) => {
    const tree = parseScript(source)
    restoreSpelling(tree)
    splitExpressions(tree)
    return generate(tree, { compact: true }).code
  }
  const printed = (source) =>
    generate(parseScript(source), { compact: true }).code

  test.each([
    ['a comma sequence', 'a(), b(), c()', 'a(); b(); c()'],
    ['a condition', 'a ? b() : (c(), d())', 'if (a) { b() } else { c(); d() }'],
    ['a short circuit', 'a && b(); a || b()', 'if (a) { b() } if (!a) { b() }'],
    [
      'an assigned choice',
      'x = a ? b : (c(), d)',
      'if (a) { x = b } else { c(); x = d }',
    ],
    [
      'an assignment inside another',
      's.push(a = b - a)',
      'a = b - a; s.push(a)',
    ],
    ['a copy inside a call', 's.push(a = b)', 'a = b; s.push(b)'],
    [
      'an assignment with an operator',
      'a *= b = s.pop()',
      'b = s.pop(); a = a * b',
    ],
    [
      'two in one comparison',
      'a = (b = s.pop()) in a',
      'b = s.pop(); a = b in a',
    ],
    ['a step of a member', '--a[b]', 'a[b] -= 1'],
    ['a thrown assignment', 'throw a = s.pop()', 'a = s.pop(); throw a'],
    [
      'work between two conditions',
      'if (a && (b(), c)) d()',
      'if (a) { b(); if (c) d() }',
    ],
    [
      'two calls with one end',
      'x = (a ? (b(), f) : g)(x)',
      'if (a) { b(); x = f(x) } else { x = g(x) }',
    ],
    [
      'a loop that tests what it pops',
      'for (a = 1; "m" !== (b = s.pop());) c()',
      'a = 1; while (1) { b = s.pop(); if (b === "m") { break } c() }',
    ],
    [
      'a loop that counts and pops',
      'for (a = 0; a < n && "m" !== (b = s.pop()); a++) c()',
      'for (a = 0; a < n; a++) { b = s.pop(); if (b === "m") { break } c() }',
    ],
    [
      'a named function called in place',
      '!function f(a) {}(b)',
      'function f(a) {} f(b)',
    ],
    [
      'work inside a declaration',
      'var a = 1, b = (c(), 2)',
      'var a = 1; c(); var b = 2',
    ],
    [
      'work inside a declared choice',
      'var a = b ? (c(), 1) : 2',
      'var a; if (b) { c(); a = 1 } else { a = 2 }',
    ],
    [
      'a constant first',
      'if (null == a || void 0 === b) c()',
      'if (a == undefined || b === undefined) c()',
    ],
  ])('%s', (_, from, to) => {
    expect(split(from)).toBe(printed(to))
  })

  test.each([
    ['a call may change what was read before', 'f(a, b = g())'],
    ['the value was read before it is written', 'f(a + (a = 1))'],
    ['a template reads a variable', 'f(`${a}`, a = g())'],
    ['the target may not be written', 'a ||= b'],
    ['the target is read first', 'a += (a = 1)'],
    ['the right side may not run', 'x = a && (b = 1)'],
    ['a field is read before the call', 'f(a.b, c = s.pop())'],
    ['a declaration with a scope of its own', 'for (let i = (a(), 0); ; ) b()'],
  ])('left alone: %s', (_, source) => {
    expect(split(source)).toBe(printed(source))
  })
})
