// The fymodule frontend over hand-written loops in the fymodule flattening template (the state's
// low bits select a case, its high bits a branch inside it), each decoded and run against its
// original: wrappers inlined, each loop the frontend can prove lowered to structured code, a loop
// whose state other code may write left as one switch level, and a loop it cannot prove refused.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import * as t from '@babel/types'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const prelude = 'var Yl = Function.prototype.call, n = Yl.bind(Yl);'

function decodeAndRun(source, calls) {
  const run = (code) => {
    const context = { RESULT: undefined }
    runInNewContext(`${code}\nRESULT = [${calls}];`, context, {
      timeout: scriptTimeout,
    })
    return context.RESULT
  }
  const { code, census } = decodeFymodule(`${prelude}\n${source}`)
  return {
    code,
    census,
    original: run(`${prelude}\n${source}`),
    decoded: run(code),
  }
}

const codes = (refusals) => refusals.map(({ code }) => code)

test('a flattened loop with wrapped cases becomes structured code', () => {
  // States: 0 doubles x and goes to 1 or 2; 1 adds one and leaves; 2 negates and leaves.
  const source = `
function pick(x) {
  var out;
  for (var S = 0; void 0 !== S;) {
    var T = 1 & S,
      K = 1 & S >> 1;
    switch (T) {
      case 0:
        n(function () {
          0 == K ? (out = x * 2, S = x > 0 ? 1 : 2) : (out = -x * 2, S = void 0);
        }, this);
        break;
      case 1:
        n(function () {
          0 == K ? (out += 1, S = void 0) : S = void 0;
        }, this);
        break;
    }
  }
  return out;
}`
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'pick(3), pick(-2), pick(0)',
  )
  expect(decoded).toEqual(original)
  expect(census.wrappers.inlined).toBe(2)
  expect(census.loops.lowered).toHaveLength(1)
  expect(census.loops.refusals).toEqual([])
  expect(code).not.toMatch(/switch|void 0 !== S|n\(function/)
  expect(code).not.toMatch(/region\d+:/)
})

test('a member called through a sequence keeps the sequence when its state is specialized', () => {
  // `(0, h.f)()` calls h.f with no `this`; folding the sequence to `h.f()` would pass h.
  const source = `
function who(x) {
  var h = { f: function () { return this === h ? "member" : "plain"; } }, out;
  for (var S = 0; void 0 !== S;) {
    var T = 1 & S,
      K = 1 & S >> 1;
    switch (T) {
      case 0:
        n(function () {
          0 == K ? (out = (0, h.f)(), S = void 0) : S = void 0;
        }, this);
        break;
    }
  }
  return out;
}`
  const { code, census, original, decoded } = decodeAndRun(source, 'who(1)')
  expect(original).toEqual(['plain'])
  expect(census.loops.lowered).toHaveLength(1)
  expect(code).toContain('(0, h.f)()')
  expect(decoded).toEqual(original)
})

test('an entry table selects its target, a missing entry the default', () => {
  // State 0 dispatches on p through `[1, 2][p - 1] || 3`; states 1 to 3 each set r and leave.
  const source = `
function entry(p) {
  var r;
  for (var S = 0; void 0 !== S;) {
    var T = 3 & S;
    switch (T) {
      case 0:
        S = [1, 2][p - 1] || 3;
        break;
      case 1:
        r = "one", S = void 0;
        break;
      case 2:
        r = "two", S = void 0;
        break;
      case 3:
        r = "other", S = void 0;
        break;
    }
  }
  return r;
}`
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'entry(1), entry(2), entry(3), entry(0)',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.lowered).toHaveLength(1)
  expect(code).not.toMatch(/switch|\[1, 2\]/)
  expect(code).not.toMatch(/region\d+:/)
})

// A case leaving through a label around the loop: `break l`, then the dead `S = void 0; break;`.
const labeled = (afterLoop) => `
function guard(x) {
  var log = [];
  l: try {
    for (var S = 0; void 0 !== S;) {
      var T = 1 & S;
      switch (T) {
        case 0:
          log.push("a"), S = x ? 1 : void 0;
          break;
        case 1:
          log.push("b");
          break l;
          S = void 0;
          break;
      }
    }${afterLoop}
  } catch (e) {
    log.push("c");
  }
  log.push("after");
  return log;
}`

test('a break of a label ending where the loop ends is the loop exit, with no new label', () => {
  const { code, census, original, decoded } = decodeAndRun(
    labeled(''),
    'guard(true), guard(false)',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.lowered).toHaveLength(1)
  expect(code).not.toMatch(/switch|region\d+:/)
})

test('a break of a label past code after the loop is refused, the loop kept', () => {
  const { code, census, original, decoded } = decodeAndRun(
    labeled('\n    log.push("tail");'),
    'guard(true), guard(false)',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.lowered).toEqual([])
  expect(codes(census.loops.refusals)).toEqual(['host-label-exit'])
  expect(code).toMatch(/switch \(T\)/)
})

test('a loop whose case writes a header variable through a pattern is refused, the loop kept', () => {
  const source = `
function pick(x) {
  var out;
  for (var S = 0; void 0 !== S;) {
    var T = 1 & S,
      K = 1 & S >> 1;
    switch (T) {
      case 0:
        [K] = [1], out = x + K, S = 1;
        break;
      case 1:
        0 == K ? (out += 1, S = void 0) : S = void 0;
        break;
    }
  }
  return out;
}`
  const { census, original, decoded } = decodeAndRun(source, 'pick(3)')
  expect(decoded).toEqual(original)
  expect(codes(census.loops.refusals)).toEqual(['header-written'])
})

test('a slot state other code may write becomes one switch level over its mask', () => {
  // v[x] = … reaches v[] by a dynamic index, so the state v[1] stays a loop; its header reads
  // `1 & v[1]` and `1 & v[1] >> 1`, mask 3. Values 1 and 3 run case 1, which reads no K: one arm.
  const source = `
function slots(x) {
  var v = [],
    log = [];
  v[x] = 0;
  for (v[1] = 0; void 0 !== v[1];) {
    var T = 1 & v[1],
      K = 1 & v[1] >> 1;
    switch (T) {
      case 0:
        0 == K ? (log.push("start"), v[1] = 1) : (log.push("k"), v[1] = void 0);
        break;
      case 1:
        log.push("one"), v[1] = 2;
        break;
    }
  }
  return log;
}`
  const { code, census, original, decoded } = decodeAndRun(source, 'slots(5)')
  expect(decoded).toEqual(original)
  expect(census.loops.lowered).toEqual([])
  expect(census.loops.switched).toEqual([
    expect.objectContaining({ mask: 3, arms: 3 }),
  ])
  // v[x] still reaches v[] after the islands: the slot program refuses whole, the switch stays.
  expect(census.slotProgram).toEqual({
    written: false,
    refusal: expect.objectContaining({ code: 'slot-array-escapes' }),
  })
  expect(code).toMatch(/switch \(3 & v\[1\]\)/)
  expect(code).toMatch(/case 1:\s*case 3:/)
  expect(code).not.toMatch(/default:|var T|K =/)
  // The init's write and the three the cases make.
  expect(code.match(/v\[1\] = /g)).toHaveLength(4)
})

// The whole expression statements of `code` that are a `&&`, `||` or `?:`.
function packedBranches(code) {
  let count = 0
  t.traverseFast(parse(code), (node) => {
    if (
      t.isExpressionStatement(node) &&
      (t.isLogicalExpression(node.expression) ||
        t.isConditionalExpression(node.expression))
    )
      count++
  })
  return count
}

test("a state's packed branches are written as statements and ifs, its values and sequences kept", () => {
  // State 0 packs its branches into the sequence of its state write: `&&` with a sequence arm,
  // `||` on a negation and on an equality, `?:` with a literal arm, a `?:` inside a `&&`; `y` and
  // the call's argument hold values and stay as written. State 1's plain sequence stays a
  // sequence, and the `&&` inside its `if` becomes an `if`.
  const source = `
function packed(a, b) {
  var log = [], y;
  for (var S = 0; void 0 !== S;) {
    var T = 1 & S;
    switch (T) {
      case 0:
        a && (log.push("and"), log.push(a)), !b || log.push("not"), a === b || log.push("ne"), b ? log.push("then") : void 0, a && (b ? log.push("both") : log.push("only a")), y = a && b, log.push(a ? 1 : 2), S = 1;
        break;
      case 1:
        log.push("x"), log.push("y");
        if (b) { a && log.push("deep"); }
        log.push(y), S = void 0;
        break;
    }
  }
  return log;
}`
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'packed(1, 0), packed(0, 1), packed(2, 2), packed(0, 0)',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.lowered).toHaveLength(1)
  expect(packedBranches(code)).toBe(0)
  expect(code).toMatch(
    /if \(a\) \{\s*log\.push\("and"\);\s*log\.push\(a\);\s*\}/,
  )
  expect(code).toMatch(/if \(b\) log\.push\("not"\);/)
  expect(code).toMatch(/if \(a !== b\) log\.push\("ne"\);/)
  expect(code).toMatch(/if \(b\) log\.push\("then"\);/)
  expect(code).toMatch(
    /if \(a\) \{\s*if \(b\) log\.push\("both"\);\s*else log\.push\("only a"\);/,
  )
  expect(code).toMatch(/a && b/)
  expect(code).toMatch(/a \? 1 : 2/)
  expect(code).toMatch(/log\.push\("x"\), log\.push\("y"\);/)
  expect(code).toMatch(/if \(b\) \{\s*if \(a\) log\.push\("deep"\);\s*\}/)
})

test("the census counts the backend's bindings left that the slot program did not write", () => {
  // The slot program's caught error and registers are its own; the input's `__recovered_x` is not.
  const outer = (body) => `!function () {
  var l = [];
  ${body}
}();`
  const own = decodeFymodule(
    outer(`try { l[1] = JSON.parse("{"); } catch (e) { l[2] = e.name; }
  RESULT = [l[1], l[2]];`),
  )
  expect(own.code).toContain('catch (__recovered_error)')
  expect(own.census.backendBindings).toBe(0)
  const left = decodeFymodule(
    outer(`var __recovered_x = 1;
  l[1] = __recovered_x;
  RESULT = [l[1]];`),
  )
  expect(left.census.backendBindings).toBe(1)
})
