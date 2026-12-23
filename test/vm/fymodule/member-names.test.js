// Member names: the last of the fymodule decoder's stages writes each member key that is a string
// and an identifier as the property it names, whichever stage put the string there. Hand-written
// sources, each decoded and run against its original.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

function decoded(body) {
  const source = `(function () {\n${body}\n})();`
  const run = (code) => {
    const context = { RESULT: undefined }
    runInNewContext(code, context, { timeout: scriptTimeout })
    return JSON.stringify(context.RESULT)
  }
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, names: census.memberNames }
}

test('a string key that is an identifier is the property, read, written, called or optional', () => {
  const { code, names } = decoded(`
  var o = { a: 1, f: function () { return this.a; } };
  o["a"] = 2;
  RESULT = [o["a"], o["f"](), o?.["a"]];`)
  expect(names).toBe(4)
  expect(code).toContain('o.a = 2;')
  expect(code).toContain('RESULT = [o.a, o.f(), o?.a];')
})

test('a reserved word is a property name', () => {
  const { code, names } = decoded(`
  var o = { "catch": 3 };
  RESULT = o["catch"];`)
  expect(names).toBe(1)
  expect(code).toContain('RESULT = o.catch;')
})

test('a string that is no identifier, a number and a name keep the brackets', () => {
  const { code, names } = decoded(`
  var o = { "a-b": 4, "0": 5, c: 6 };
  function read(k) { return o[k]; }
  RESULT = [o["a-b"], o["0"], o[0], read("c"), read("a-b")];`)
  expect(names).toBe(0)
  expect(code).toContain(
    'RESULT = [o["a-b"], o["0"], o[0], read("c"), read("a-b")];',
  )
  expect(code).toContain('return o[k];')
})

test('a key a stage folds into its use and one the string-name fold writes are both the property', () => {
  const { code, names } = decoded(`
  function take(list) {
    var t;
    t = "sl" + "ice";
    return list[t](1)[K];
  }
  var K = "length";
  RESULT = take([1, 2, 3]);`)
  expect(names).toBe(2)
  expect(code).toContain('return list.slice(1).length;')
})
