import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { writeForClauses } from '../../../../../src/vm/switch/to-source.js'

// The for-clause rule on hand-built source, off every decoder's input path: what it writes for a
// tree, whoever produced the tree.
function forClauses(source) {
  const tree = parse(source, { sourceType: 'script' })
  writeForClauses(tree)
  return generate(tree).code
}

const oneLine = (code) => code.replace(/\s+/g, ' ').trim()

test.each([
  ['i++', 'i++'],
  ['i += 2', 'i += 2'],
  ['i--', 'i--'],
  ['i = i + 1', 'i = i + 1'],
])(
  'a plain name written before the loop and stepped %s at its end is a for',
  (step, update) => {
    expect(oneLine(forClauses(`i = 0; while (i < n) { f(i); ${step}; }`))).toBe(
      `for (i = 0; i < n; ${update}) { f(i); }`,
    )
  },
)

test('a loop a continue targets stays a while, labeled or not', () => {
  const plain = 'i = 0; while (i < n) { if (g(i)) continue; i++; }'
  expect(oneLine(forClauses(plain))).toBe(oneLine(plain))
  const labeled = 'i = 0; L: while (i < n) { for (;;) { continue L; } i++; }'
  expect(oneLine(forClauses(labeled))).toBe(oneLine(labeled))
})

test('a continue of an inner loop or a nested function leaves the outer loop a for', () => {
  expect(
    oneLine(
      forClauses(
        'i = 0; while (i < n) { for (;;) { continue; } h(function () { while (x) continue; }); i++; }',
      ),
    ),
  ).toBe(
    'for (i = 0; i < n; i++) { for (;;) { continue; } h(function () { while (x) continue; }); }',
  )
})

test('a step reading a name the body declares lexically stays in the body', () => {
  const source = 'i = 0; while (i < n) { let k = f(i); i = i + k; }'
  expect(oneLine(forClauses(source))).toBe(oneLine(source))
  expect(
    oneLine(forClauses('i = 0; while (i < n) { var k = f(i); i = i + k; }')),
  ).toBe('for (i = 0; i < n; i = i + k) { var k = f(i); }')
})

test('no write just before the loop, a member, or a test not reading the name: a while', () => {
  for (const source of [
    'i = 0; g(); while (i < n) { f(i); i++; }',
    'a.i = 0; while (a.i < n) { f(a.i); a.i++; }',
    'i = 0; while (j < n) { f(i); i++; }',
    'i += 1; while (i < n) { f(i); i++; }',
  ])
    expect(oneLine(forClauses(source))).toBe(oneLine(source))
})
