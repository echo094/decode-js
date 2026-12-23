// The parameters a merged function's split leaves unread, dropped with their arguments: hand-written
// sources in the fymodule template, their merged function in the lowered form the split receives,
// decoded with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { splitMergedFunctions } from '../../../src/vm/fymodule/merged-functions.js'
import { removeUnreadWrites } from '../../../src/vm/fymodule/unread-writes.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  expect(census.merged.refusals).toEqual([])
  return {
    code,
    dropped: census.unread.parameters + census.afterUnread.parameters,
    left: census.unreadParameters,
  }
}

// The outer function: the global object, the bound `call`, and the slot captures of `call`, `bind`
// and `call.bind(call)`.
const outer = (body) => `!function () {
  var k = null;
  if ("undefined" != typeof globalThis) k = globalThis;else if ("undefined" != typeof global) k = global;else if ("undefined" != typeof self) k = self;else {
    if ("undefined" == typeof window) throw new Error("Unable to detect global object.");
    k = window;
  }
  var Yl = Function.prototype.call,
    n = Yl.bind(Yl),
    l = [];
  l[70] = k["Function"]["prototype"]["call"];
  l[71] = k["Function"]["prototype"]["bind"];
  l[72] = l[70]["bind"](l[70]);
  ${body}
}();`

// A merged function `M(p, a, b, c)`, its selector `p`: `first` runs for 0, `second` for 1.
const merged = (first, second) => `function M(p, a, b, c) {
    var r = 0;
    region0: {
      let S;
      S = p - 0;
      if (S === 0) {
        ${first}
      } else {
        if (S === 1) {
          ${second}
        }
      }
    }
    return r;
  }`

test('a parameter only a sibling reads goes, a middle and a last one, with its arguments', () => {
  const { code, dropped, left } = decoded(
    outer(`${merged('r = "0" + a + c;', 'r = "1" + b;')}
  var x = [7], y = [8];
  RESULT = [M(0, 1, x, 3), M(1, y, 2, !0), M(1, 4, 5)];`),
  )
  expect(code).toMatch(/function M_0\(a, c\)/)
  expect(code).toMatch(/function M_1\(b\)/)
  expect(code).toContain('[M_0(1, 3), M_1(2), M_1(5)]')
  expect([dropped, left]).toEqual([3, 0])
})

test('a parameter read only to pass a dropped one goes after it', () => {
  // `M_0` reads `b` only for `M_1`'s second parameter, which `M_1` never reads.
  const { code, left } = decoded(
    outer(`${merged('r = "0" + M(1, a, b);', 'r = "1" + a;')}
  RESULT = [M(0, 1, 2, 3)];`),
  )
  expect(code).toMatch(/function M_0\(a\)/)
  expect(code).toContain('M_1(a)')
  expect(code).toContain('[M_0(1)]')
  expect(left).toBe(0)
})

test('an argument that could run code or throw keeps its parameter', () => {
  const { code, left } = decoded(
    outer(`${merged('r = "0" + c;', 'r = "1" + a;')}
  var log = [], f = function (v) { log.push(v); return v; };
  var miss;
  try { M(1, 1, absent, 2); } catch (e) { miss = e.name; }
  RESULT = [M(0, f(1), f(2), 3), M(1, 4), log, miss];`),
  )
  expect(code).toMatch(/function M_0\(a, b, c\)/)
  // `M_1`'s last goes; its second takes a global's read, which throws where it is missing.
  expect(code).toMatch(/function M_1\(a, b\)/)
  expect(code).toContain('M_1(1, absent)')
  expect(left).toBe(3)
})

test('a parameter at or after a spread stays, one before it goes', () => {
  const { code, left } = decoded(
    outer(`${merged('r = "0" + b;', 'r = "1" + a;')}
  var xs = [5, 6];
  RESULT = [M(0, 1, ...xs), M(1, ...xs)];`),
  )
  expect(code).toMatch(/function M_0\(b, c\)/)
  expect(code).toMatch(/function M_1\(a, b, c\)/)
  expect(left).toBe(3)
})

test('a bound function loses only the parameters after its last read one, or those the bind fixes', () => {
  const { code, left } = decoded(
    outer(`${merged('r = "0" + b;', 'r = "1" + b;')}
  var g = n(l[72], null, l[71], M, null, 0), h = n(l[72], null, l[71], M, null, 1, 9);
  RESULT = [g(1, 2, 3), h(4, 5)];`),
  )
  // `g`'s callers pass `a` by position; `h`'s bind passes it itself.
  expect(code).toMatch(/function M_0\(a, b\)/)
  expect(code).toMatch(/function M_1\(b\)/)
  expect(code).toContain('Function_prototype_bind, M_1, null)')
  expect(left).toBe(1)
})

test('a function expression calling itself keeps its calls and list in step', () => {
  // The two stages alone, on a merged function held in a slot's variable: inside `X_0`, `X_0` names
  // the function expression itself, no mention of the variable holding it. `y` is a backend `let`,
  // read in a nested function.
  const source = `(function () {
    let X, y;
    y = 7;
    X = ${merged('r = a > 0 ? "x" + X(0, a - 1, 9, c) : c;', 'r = b;').replace('function M', 'function ')};
    RESULT = [function () { return X(0, 2, y, 3); }(), X(1, 4, 5), y];
  })();`
  const ast = parse(source)
  for (const { id } of ast.program.body[0].expression.callee.body.body[0]
    .declarations)
    id.extra = { ...id.extra, fymoduleSlot: true, fymoduleRegister: true }
  expect(splitMergedFunctions(ast)).toMatchObject({ split: 1, written: 2 })
  expect(removeUnreadWrites(ast, []).parameters).toBe(3)
  const { code } = generate(ast)
  expect(run(code)).toEqual(run(source))
  expect(code).toMatch(/X_0 = function X_0\(a, c\)/)
  expect(code).toContain('X_0(a - 1, c)')
  expect(code).toContain('X_0(2, 3)')
  expect(code).toMatch(/X_1 = function X_1\(b\)/)
})

test("the program's own function keeps its unread parameter", () => {
  const { code, dropped } = decoded(
    outer(`function own(a, b) { return a + "!" + a; }
  RESULT = [own(1, 2), own(3, 4)];`),
  )
  expect(code).toMatch(/function own\(a, b\)/)
  expect(dropped).toBe(0)
})
