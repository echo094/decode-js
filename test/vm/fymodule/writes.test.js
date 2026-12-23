// Whether a place writes a name or a member (`host-names/writes.js`), over each form that can: the
// occurrences of `x` in a program, and the member `o.p` at a Babel path.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import traverse from '@babel/traverse'
import { hostOccurrences } from '../../../src/vm/fymodule/host-names/host-names.js'
import {
  isDeclaration,
  isWrite,
  isWrittenPath,
} from '../../../src/vm/fymodule/host-names/writes.js'

const occurrences = (code) =>
  hostOccurrences(parse(code).program, new Set(['x']))

test.each([
  'x = 1',
  'x += 1',
  'x++',
  'var x = 1',
  'for (x in o);',
  'for (x of o);',
  'for (var x in o);',
  'for (var x of o);',
  '[x] = o',
  '[...x] = o',
  '[x = 1] = o',
  '({ a: x } = o)',
  '({ a: x = 1 } = o)',
  '({ ...x } = o)',
  '[[x]] = o',
  'var [x] = o',
  'function x() {}',
  'class x {}',
])('%s writes x', (code) => {
  expect(occurrences(code).map(isWrite)).toContain(true)
  expect(occurrences(code).some(isDeclaration)).toBe(false)
})

test.each([
  'f(x)',
  'y = x',
  'var y = x',
  'x.p = 1',
  'x[0]++',
  'o[x] = 1',
  '[y = x] = o',
  '({ [x]: y } = o)',
  'f({ a: x })',
  'for (y in x);',
  'for (var y of x);',
  'delete x',
])('%s reads x', (code) => {
  const found = occurrences(code)
  expect(found.length).toBe(1)
  expect(found.some(isWrite)).toBe(false)
  expect(found.some(isDeclaration)).toBe(false)
})

test('a declarator with no value and no loop head only declares its name', () => {
  for (const code of ['var x', 'for (var x; ; );']) {
    const [found] = occurrences(code)
    expect(isWrite(found)).toBe(false)
    expect(isDeclaration(found)).toBe(true)
  }
})

test('a member is written in the places a name is', () => {
  const written = (code) => {
    const found = []
    traverse(parse(code), {
      MemberExpression: (path) => void found.push(isWrittenPath(path)),
    })
    return found
  }
  for (const code of [
    'o.p = 1',
    'o.p++',
    'for (o.p in q);',
    '[o.p] = q',
    '({ a: o.p } = q)',
  ])
    expect(written(code)).toEqual([true])
  for (const code of ['f(o.p)', 'y = o.p', 'f({ a: o.p })', '[y = o.p] = q'])
    expect(written(code)).toEqual([false])
})
