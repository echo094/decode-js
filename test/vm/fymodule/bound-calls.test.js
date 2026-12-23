// Bound calls: hand-written calls through the fymodule prelude's bound `call`, each decoded and
// run against its original. `n(F, null, a…)` becomes `F(a…)` where `F` is a function the program
// makes, in place or held by a name written once, and the direct call gives it the same `this`.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const prelude = 'var Yl = Function.prototype.call, n = Yl.bind(Yl);'

function decodeAndRun(body) {
  const source = `${prelude}\n(function () {\n${body}\n})();`
  const run = (code) => {
    const context = { RESULT: undefined }
    runInNewContext(code, context, { timeout: scriptTimeout })
    return JSON.stringify(context.RESULT)
  }
  const { code, census } = decodeFymodule(source)
  return {
    code,
    census: census.boundCalls,
    original: run(source),
    decoded: run(code),
  }
}

test('a call of a function written once is a direct call', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  var F = function (a, b) { return a + b; };
  function G(a) { return a * 2; }
  RESULT = [n(F, null, 1, 2), n(G, void 0, 3), n(F, undefined, 4, 5)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 3, kept: 0 })
  expect(code).toContain('F(1, 2)')
  expect(code).toContain('G(3)')
  expect(code).toContain('F(4, 5)')
  expect(code).not.toMatch(/\bn\(/)
})

test('a callee no single write proves a function keeps the call', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  function pick(flag) {
    var F = function (a) { return a + 1; };
    if (flag) F = function (a) { return a + 2; };
    return n(F, null, 1);
  }
  function call(f, a) { return n(f, null, a); }
  RESULT = [pick(0), pick(1), call(pick, 2)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 0, kept: 2 })
  expect(code).toContain('n(F, null, 1)')
  expect(code).toContain('n(f, null, a)')
})

test('a this given keeps the call', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  var o = { k: 7 };
  var F = function () { return this.k; };
  RESULT = [n(F, o)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 0, kept: 1 })
  expect(code).toContain('n(F, o)')
})

// `null` and `undefined` both reach a sloppy function as the global object; a strict function sees
// the value it is given, `null` through the bound `call` and `undefined` in a direct call.
test('a sloppy function reading this, or a strict one not reading it, is called directly; a strict one reading it is kept', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  var sloppy = function () { return typeof this; };
  var quiet = function (a) { "use strict"; return a; };
  var strict = function () { "use strict"; return this === null; };
  RESULT = [n(sloppy, null), n(quiet, null, 1), n(strict, null)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 2, kept: 1 })
  expect(code).toContain('sloppy()')
  expect(code).toContain('quiet(1)')
  expect(code).toContain('n(strict, null)')
})

test('a function calling itself through its own name is called directly', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  var R;
  R = function count(k) { return k ? 1 + n(count, null, k - 1) : 0; };
  RESULT = [n(R, null, 3), n(R, null, 1)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 3, kept: 0 })
  expect(code).toContain('count(k - 1)')
  expect(code).toContain('R(3)')
  expect(code).toContain('R(1)')
})

test('a function in place is called directly under the same this conditions', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  var o = { k: 7 };
  RESULT = [
    n(function (a) { return typeof this + a; }, null, 1),
    n(function (a) { "use strict"; return a; }, void 0, 2),
    n(function () { "use strict"; return this === null; }, null),
    n(function () { return this.k; }, o),
  ];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 2, kept: 2 })
  expect(code.match(/\bn\(function/g)).toHaveLength(2)
  expect(code).toMatch(/\}\(1\)/)
  expect(code).toMatch(/\}\(2\)/)
  expect(code).toMatch(/this === null;\s*\}, null\)/)
  expect(code).toMatch(/this\.k;\s*\}, o\)/)
})

// The host fold writes a function a temporary holds into the bound call that reads it once,
// before this stage runs.
test('a function the host fold writes into the call is called directly', () => {
  const { code, census, original, decoded } = decodeAndRun(`
  function run(q) {
    var f, r;
    f = function z(a) { return a ? a + z(a - 1) : 0; };
    r = n(f, null, q);
    return r;
  }
  RESULT = [run(3)];`)
  expect(decoded).toEqual(original)
  expect(census).toEqual({ folded: 1, kept: 0 })
  expect(code).toMatch(/function z\(a\) \{[^}]*\}\(q\)/)
  expect(code).not.toMatch(/\bn\(/)
})
