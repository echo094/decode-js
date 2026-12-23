// The built-ins the machinery captured for itself, gone once it is decoded: the island template's
// prelude and a flattening wrapper's bound `call`, decoded with `decodeFymodule` and run against
// their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { program, words } from './island-template.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census }
}

test("a decoded island's helpers go, the never used ones and what only they read with them", () => {
  const { code, census } = decoded(
    program({
      words,
      extra:
        'var w = DataView, en = w.prototype.getInt8, Li = Y(en), Ji = Object;',
    }),
  )
  expect(census.islands.decoded).toHaveLength(1)
  expect(code).not.toMatch(
    /DataView|getInt8|Object|Uint16Array|\bArray\b|fromCharCode|\.bind\(|\bY\b/,
  )
})

test('a helper the program reads, and a capture made after program code, stay', () => {
  const { code } = decoded(
    program({
      words,
      extra:
        'var used = Date, Fl = Math.floor, fl = Y(Fl); var first = [used.length], late = Date;',
      result: '[v, first, fl(null, 2.5)]',
    }),
  )
  expect(code).toMatch(/used = Date/)
  expect(code).toMatch(/fl = Y\(Fl\)/)
  expect(code).toMatch(/late = Date/)
  expect(code).not.toMatch(/Uint16Array/)
})

test('the helpers of an island left as it is stay', () => {
  const { code, census } = decoded(
    program({ words, owner: 'v[9] = 1;', extra: 'var Ji = Object;' }),
  )
  expect(census.islands.decoded).toHaveLength(0)
  expect(code).toMatch(/Ji = Object/)
})

// A flattened loop whose case is wrapped, `n(function () { … }, this)`, or written in place.
const flattened = (body) => `function f(x) {
  var m = Function.prototype.call, n = m.bind(m), out;
  for (var S = 0; void 0 !== S;) {
    var T = 3 & S;
    switch (T) {
      case 0: ${body} break;
      case 1: out = x + 1, S = void 0; break;
    }
  }
  return out;
}
RESULT = [f(1), f(2)];`

test("the wrappers' bound call goes once they are inlined, with the call it binds", () => {
  const wrapped = decoded(flattened('n(function () { S = 1; }, this);'))
  expect(wrapped.census.wrappers.inlined).toBe(1)
  expect(wrapped.code).not.toMatch(/Function\.prototype\.call|bind/)
  // The control: no wrapper called through it, so it is the program's.
  const plain = decoded(flattened('S = 1;'))
  expect(plain.code).toMatch(/n = m\.bind\(m\)/)
})
