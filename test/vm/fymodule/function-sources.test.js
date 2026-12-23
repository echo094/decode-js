// The program's reads of its own functions as text: an outer function's name given a function,
// read as `toString()` and through `+` with a string by a function run after the write, each
// decoded with `decodeFymodule` and run against the original. The input is written on one line, so
// the decoded output prints every function differently and only a restored read gives the original
// text.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

// `same`: the decode runs as the original; a kept read prints the decoded text, so a control
// that keeps one compares only the output and the census.
const decoded = (source, { same = true } = {}) => {
  const { code, census } = decodeFymodule(source)
  if (same) expect(run(code)).toEqual(run(source))
  return { code, census: census.functionSources }
}

// An outer function: `g` is written a function, `take` reads it as text in four forms; `before`
// runs before the write, `after` after it.
const outer = ({ before = '', after = '' }) =>
  '(function(){var g;' +
  'function take(){return [g.toString().split("\\n").length,g+"",""+g,(g+"x").length]}' +
  before +
  'g=function Mn(a){return a+1};' +
  after +
  'RESULT=take()})();'

test("an outer function's name read as text by a function run after its write reads the input's text", () => {
  const { code, census } = decoded(outer({}))
  // The text once, declared first in the outer function; the four reads read its name.
  const text = JSON.stringify('function Mn(a){return a+1}')
  expect(code.split(text)).toHaveLength(2)
  expect(code).toMatch(
    new RegExp(
      `^\\(function \\(\\) \\{\\s*var _g_source = ${text.replace(/[(){}+]/g, '\\$&')};`,
    ),
  )
  expect(code).toContain(
    '[_g_source.split("\\n").length, _g_source, _g_source, (_g_source + "x").length]',
  )
  expect(census).toEqual({ restored: 4, kept: 0 })
})

test('a read a function called before the write runs keeps the name', () => {
  const { code, census } = decoded(
    outer({
      before:
        'var early=(function(){try{return take()}catch(e){return "early"}})();',
    }),
    { same: false },
  )
  expect(code).toMatch(/g\.toString\(\)/)
  expect(census).toEqual({ restored: 0, kept: 4 })
})

test('a name written two functions keeps its reads', () => {
  // Read after each write: either function's text alone is wrong for one of the reads.
  const source =
    '(function(){var g;function take(){return [g+"",g.toString()]}' +
    'g=function Mn(a){return a+1};var first=take();' +
    'g=function Other(){};RESULT=[first,take()]})();'
  const { code, census } = decoded(source, { same: false })
  expect(code).toMatch(/g\.toString\(\)/)
  expect(census).toEqual({ restored: 0, kept: 2 })
})

test('a function whose member is written keeps its reads', () => {
  const { code, census } = decoded(
    outer({ after: 'g.toString=function(){return "own"};' }),
    { same: false },
  )
  expect(code).toMatch(/g\.toString\(\)/)
  expect(census).toEqual({ restored: 0, kept: 4 })
})

test("a declared function read as text reads the input's text", () => {
  const source =
    '(function(){function h(b){return b*2}' +
    'function take(){return [h+"",h.toString()]}RESULT=take()})();'
  const { code, census } = decoded(source)
  expect(code).toContain(
    `var _h_source = ${JSON.stringify('function h(b){return b*2}')};`,
  )
  expect(code).toContain('[_h_source, _h_source]')
  expect(census).toEqual({ restored: 2, kept: 0 })
})

test('an outer function whose parameter has a default keeps its reads', () => {
  // The default runs before the body's first statement, where the text would be declared.
  const source =
    '(function(z=0){var g;function take(){return [g+"",g.toString()]}' +
    'g=function Mn(a){return a+1};RESULT=take()})();'
  const { code, census } = decoded(source, { same: false })
  expect(code).toMatch(/g\.toString\(\)/)
  expect(census).toEqual({ restored: 0, kept: 2 })
})

test("a function the slot program writes anew, a frame, read as text reads the input's text", () => {
  // `Mn` indexes its own slot array, so the slot program lowers it as a frame and writes a new
  // function; the record of the input's text carries over to it.
  const source =
    '!function(){var l=[];' +
    'l[5]=function Mn(a){var v=[];v[0]=a;v[1]=v[0]+1;return v[1]};' +
    'l[6]=function(){return [l[5].toString(),(0,l[5])(2)]};' +
    'RESULT=(0,l[6])()}();'
  const { code, census } = decodeFymodule(source)
  expect(census.slotProgram.written).toBe(true)
  expect(run(code)).toEqual(run(source))
  expect(census.functionSources).toEqual({ restored: 1, kept: 0 })
  expect(code).toContain(
    JSON.stringify('function Mn(a){var v=[];v[0]=a;v[1]=v[0]+1;return v[1]}'),
  )
})
