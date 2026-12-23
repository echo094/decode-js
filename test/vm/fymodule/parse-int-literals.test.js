// Numbers written through a `parseInt` alias: hand-written sources in the fymodule template (the
// alias in the first `var` of the outer function), each decoded and run against its original. A
// proved alias's literal calls fold to their numbers; its data calls stay; an alias that may not
// hold `parseInt` at every call is refused and left as it is.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

function decodeAndRun(source) {
  const run = (code) => {
    const context = { RESULT: undefined }
    runInNewContext(code, context, { timeout: scriptTimeout })
    return context.RESULT
  }
  const { code, census } = decodeFymodule(source)
  return { code, census, original: run(source), decoded: run(code) }
}

// The template: an IIFE whose first statement declares the alias among inert initializers.
const template = (body, first = 'var zn = void 0, i = parseInt, k = null;') => `
!function () {
  ${first}
  ${body}
}();`

test('literal calls through the alias fold to their numbers, in every radix', () => {
  const source = template(`
    var words = [];
    words.push(1, i("1100100", 2), i("13", 8), i("ff", 16), i("42", 10), i("7"), i("-12", 10));
    function read(j) { return words[j * i("100", 2) % words.length]; }
    RESULT = [words, read(1)];`)
  const { code, census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals).toEqual({ folded: 7, kept: 0, refusals: [] })
  expect(code).toMatch(/push\(1, 100, 11, 255, 42, 7, -12\)/)
  expect(code).toMatch(/j \* 4 %/)
})

test('a call on data stays, and a nested function that redeclares the name is not the alias', () => {
  const source = template(`
    var hex = "1f";
    function own() { var i = function (a) { return a + "!"; }; return i("10", 2); }
    RESULT = [i(hex, 16), i("10", 2), own(), hex];`)
  const { code, census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals).toEqual({ folded: 1, kept: 1, refusals: [] })
  expect(code).toMatch(/i\(hex, 16\)/)
  expect(code).toMatch(/return i\("10", 2\)/)
})

test('an alias written again is refused and left as it is', () => {
  const source = template(`
    var first = i("10", 2);
    i = function () { return -1; };
    RESULT = [first, i("10", 2)];`)
  const { code, census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals.folded).toBe(0)
  expect(census.literals.refusals.map((r) => r.code)).toEqual([
    'parse-int-alias-written',
  ])
  expect(code).toMatch(/var first = i\("10", 2\)/)
})

test('an alias set after code that runs first is refused', () => {
  const early = template(
    `var i = parseInt;
    RESULT = [early, i("10", 2)];`,
    'var early = typeof i === "function" ? i("10", 2) : "unset";',
  )
  const late = decodeAndRun(early)
  expect(late.decoded).toEqual(late.original)
  expect(late.census.literals.refusals.map((r) => r.code)).toEqual([
    'parse-int-alias-late',
  ])

  const afterCall = template(
    'RESULT = [i("10", 2)];',
    'var zn = (function () { return 0; })(), i = parseInt;',
  )
  expect(
    decodeFymodule(afterCall).census.literals.refusals.map((r) => r.code),
  ).toEqual(['parse-int-alias-late'])
})

test('with or a direct eval anywhere refuses the alias', () => {
  for (const body of [
    'var o = {}; with (o) { RESULT = [i("10", 2)]; }',
    'eval("0"); RESULT = [i("10", 2)];',
  ]) {
    const { census, original, decoded } = decodeAndRun(template(body))
    expect(decoded).toEqual(original)
    expect(census.literals.refusals.map((r) => r.code)).toEqual([
      'parse-int-hidden-write',
    ])
  }
})

test('a program that declares parseInt itself has no alias of the global', () => {
  const source = `function parseInt(s) { return s.length; }
${template('RESULT = [i("10", 2)];')}`
  const { code, census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals).toEqual({ folded: 0, kept: 0, refusals: [] })
  expect(code).toMatch(/i\("10", 2\)/)
})

test('a parameter default runs before the body, so the alias is refused', () => {
  const source = `
!function (a = 0) {
  var i = parseInt;
  RESULT = [i("10", 2), a];
}();`
  const { census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals.refusals.map((r) => r.code)).toEqual([
    'parse-int-alias-late',
  ])
})

test('a call with an extra argument stays', () => {
  const source = template('RESULT = [i("10", 2, 0)];')
  const { census, original, decoded } = decodeAndRun(source)
  expect(decoded).toEqual(original)
  expect(census.literals).toEqual({ folded: 0, kept: 1, refusals: [] })
})
