// The merged functions split after the flattening is undone: hand-written sources in the fymodule
// template (an outer function proving its global object, the bound `call` `n`, the slot array `l`,
// recovered as variables, with the captured `call` and `bind`), decoded with `decodeFymodule` and
// run against their originals. The edge cases are written in the lowered form the split receives.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { splitMergedFunctions } from '../../../src/vm/fymodule/merged-functions.js'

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

// The outer function: the global object's `typeof` chain, the bound `call`, the slot array, and
// the slot captures of `call`, `bind` and `call.bind(call)`.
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

// A merged function in the flattening template: `[1, 2][p - 0] || 3` selects its entry, state 3
// the default; each state leaves. Entries 1 and 2 each read a variable of their own, twice.
const flattened = `function (p, a) {
  var r, s, u;
  for (var S = 0; void 0 !== S;) {
    var T = 3 & S;
    switch (T) {
      case 0: S = [1, 2][p - 0] || 3; break;
      case 1: s = a.length, r = "one:" + a + s + s, S = void 0; break;
      case 2: u = a.length, r = "two:" + a + u + u, S = void 0; break;
      case 3: r = "other:" + a, S = void 0; break;
    }
  }
  return r;
}`

test('a merged function in a slot splits by selector; calls, direct calls and binds name their own', () => {
  const { code, census } = decoded(
    outer(`l[6] = ${flattened.replace('function', 'function M')};
  var g = n(l[72], null, l[71], l[6], null, 1);
  RESULT = [n(l[6], null, 0, "x"), (0, l[6])(1, "y"), (0, l[6])(5, "z"), g("w")];`),
  )
  expect(census.builtins).toEqual({
    captures: 3,
    reads: 4,
    dropped: 3,
    kept: 0,
  })
  expect(census.merged).toEqual({
    found: 1,
    split: 1,
    kept: 0,
    refusals: [],
    written: 3,
    mentions: { direct: 3, bind: 1 },
  })
  expect(code).toMatch(/var M_0 = function M_0\(a\)/)
  expect(code).toContain('M_0("x")')
  expect(code).toContain('M_1("y")')
  expect(code).toContain('M_5("z")')
  expect(code).toContain(
    'n(bound_Function_prototype_call, null, Function_prototype_bind, M_1, null)',
  )
  expect(code).not.toMatch(
    /__recovered_r_0_0|\bl\[|__recovered_r_0_(6|7[012])\b/,
  )
  // The default's function holds neither entry's code; each entry's only its own variable.
  const body = (name) =>
    code.slice(code.indexOf(`${name} = function`)).split(/\n {4}\S/)[0]
  expect(body('M_5')).not.toMatch(/one|two/)
  expect(body('M_0')).toMatch(/var s;/)
  expect(body('M_1')).toMatch(/var u;/)
})

test('a merged function declaration splits into declarations', () => {
  const { code, census } = decoded(
    outer(`${flattened.replace('function', 'function M')}
  RESULT = [M(0, "x"), n(M, null, 1, "y")];`),
  )
  expect(census.merged).toMatchObject({ split: 1, written: 2 })
  expect(code).toMatch(/function M_0\(a\)/)
  expect(code).toMatch(/function M_1\(a\)/)
  expect(code).not.toMatch(/function M\(/)
})

// A lowered merged function (the selector's `let`, its write, the ladder) with `extra` in its body
// and `calls` after it.
const lowered = (extra, calls, head = 'function M(p, a)') =>
  outer(`${head} {
    var r = 0;
    region0: {
      let S;
      S = p - 0;
      if (S === 0) {
        r = 1;
        if (a) break region0;
        r = 2;
      } else {
        if (S === 1) {
          r = 3;
        }
      }
      ${extra}
      return r;
    }
    return -1;
  }
  RESULT = [${calls}];`)

test('a break of the region label leaves past the return in the split function too', () => {
  const { code, census } = decoded(lowered('', 'M(0, true), M(0, false), M(1)'))
  expect(census.merged).toMatchObject({ split: 1, written: 2 })
  expect(code).toMatch(/function M_0\(a\) \{[^]*break region0;[^]*return -1;/)
})

test('code after the selector ladder runs in every split function', () => {
  const { code, census } = decoded(
    lowered('r += 10;', 'M(0, false), M(1), M(2)'),
  )
  expect(census.merged).toMatchObject({ split: 1, written: 3 })
  expect(code.match(/r \+= 10;/g)).toHaveLength(3)
})

test.each([
  ['this', 'r += this ? 0 : 0;', 'M(0, 1)', 'merged-function-context'],
  ['arguments', 'r += arguments.length;', 'M(0, 1)', 'merged-function-context'],
  ['a direct eval', 'eval("r");', 'M(0, 1)', 'merged-function-dynamic-scope'],
  [
    'a non-literal selector',
    '',
    'M(0, 1), M([0][0], 1)',
    'merged-function-selector',
  ],
  [
    'the function passed as a value',
    '',
    'M(0, 1), [M][0](1, 1)',
    'merged-function-mention',
  ],
])('a function reading %s stays merged', (_, extra, calls, code) => {
  const { code: out, census } = decoded(lowered(extra, calls))
  expect(census.merged).toMatchObject({ found: 1, split: 0 })
  expect(census.merged.refusals.map((r) => r.code)).toEqual([code])
  expect(out).toMatch(/function M\(p, a\)/)
})

test('a declaration in a nested list goes from the functions whose selector leaves it unused', () => {
  // The split alone: a later stage drops what the decode leaves unread.
  const ast = parse(
    lowered('', 'M(0, true), M(1)')
      .replace('let S;', 'var only; let S;')
      .replace('r = 3;', 'only = r + 3; r = only * only;'),
  )
  expect(splitMergedFunctions(ast, [])).toMatchObject({ split: 1, written: 2 })
  const [, zero, one] = generate(ast).code.split(/function M_/)
  expect(zero).not.toContain('only')
  expect(one).toContain('var only;')
})

test('a function reading its own name stays merged', () => {
  const { census } = decoded(
    lowered('r += typeof Own;', '(0, l[3])(0, 1)', 'l[3] = function Own(p, a)'),
  )
  expect(census.merged.refusals.map((r) => r.code)).toEqual([
    'merged-function-own-name',
  ])
})

test('a function whose slot variable is written again stays merged', () => {
  const { census } = decoded(
    lowered(
      '',
      // Conditional, so the last call may read either value: one web, not split.
      '(0, l[3])(0, 1), Math.random() < 2 && (l[3] = function () { return 9; }), (0, l[3])(1)',
      'l[3] = function M(p, a)',
    ),
  )
  expect(census.merged.refusals.map((r) => r.code)).toEqual([
    'merged-function-written',
  ])
})

test('a merged function at the program top level stays merged', () => {
  const source = `function M(p) {
  let S;
  S = p - 0;
  if (S === 0) return "zero";
  return "other";
}
RESULT = [M(0), M(1)];`
  const { code, census } = decoded(source)
  expect(census.merged.refusals.map((r) => r.code)).toEqual([
    'merged-function-global',
  ])
  expect(code).toContain('function M(p)')
})

test('a selector parameter also read as data is no merged function', () => {
  const { census } = decoded(lowered('r += p;', 'M(0, 1), M(1, 1)'))
  expect(census.merged).toMatchObject({ found: 0, split: 0, refusals: [] })
})
