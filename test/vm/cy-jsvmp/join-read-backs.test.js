// The read an assignment is followed by where it leaves no value.
import { beforeAll, expect, test } from 'vitest'
import { encode } from '../../../scripts/cy-jsvmp-cells/encode.mjs'
import { decodeEncoded } from './support/decode.js'

const SOURCES = {
  target: 'function f(){ return "a" } var o = {}; o[f()] = 5; o[f()] += 1',
  used: 'var o = {}, x; x = o.n = 4; g(o.n = 5, x)',
  inner: 'var o = {}, x; o[x = h()] = 1; g(x)',
  arms: 'var o = {}; o.n = c ? 1 : 2; o.m = a && b',
  sequence: 'var o = [], e = p(), i = p(); while (e < 3) { o[e++] = h(i++); o.n = i-- }',
  key: 'var k; for (k in o) { k.go() }',
  keyFirst: 'var k; for (k in o) { g(k) }',
  update: 'var o = { n: 1 }; o.n++; g(o.n)',
  updateReturned: 'function f(o){ o.n++; return o.n } f(o)',
  plusOne: 'var o = { n: 1 }; o.n = o.n + 1; g()',
}
const decoded = {}
beforeAll(async () => {
  const each = async ([name, source]) => {
    const encoded = await encode({ source, edition: 'jiajianbian' })
    decoded[name] = decodeEncoded(encoded).output
  }
  await Promise.all(Object.entries(SOURCES).map(each))
}, 3600000)

const count = (name, pattern) => decoded[name].match(pattern)?.length ?? 0

test('a target is evaluated for the store, not again for the value', () => {
  // `+=` evaluates it twice in either edition.
  expect(count('target', /c_f_0\(\)/g)).toBe(3)
})
test('the value of an assignment used by a statement', () => {
  expect(count('used', /\.n = /g)).toBe(2)
  expect(count('used', /\.n(?! = )/g)).toBe(0)
})
test('a target that assigns itself', () => {
  expect(count('inner', /h\(\)/g)).toBe(1)
})
test('a value with arms is found whole', () => {
  expect(decoded.arms).toMatch(/\.n = c \? 1 : 2/)
  expect(decoded.arms).toMatch(/\.m = a && b/)
})
test('a value that holds an update is found whole', () => {
  expect(count('sequence', /\+\+/g)).toBe(2)
  expect(count('sequence', /\w+\.n/g)).toBe(1)
  expect(decoded.sequence).toMatch(/\] = h\(\w+\+\+\);\s*\w+\.n = \w+--;\s*\}/)
})
test.each(['key', 'keyFirst'])('the body of a for...in keeps its first read (%s)', (name) => {
  expect(decoded[name]).toMatch(/for \((\w+) in o\) \{\s*(\1\.go\(\)|g\(\1\))/)
})
test('an update before a read of the same property', () => {
  expect(decoded.update).toMatch(/\.n\+\+;\s*g\(\w+\.n\)/)
  expect(decoded.updateReturned).toMatch(/\.n\+\+;\s*return \w+\.n/)
})
test('an addition of one is an assignment', () => {
  expect(decoded.plusOne).toMatch(/\.n = \w+\.n \+ 1;\s*g\(\)/)
})
