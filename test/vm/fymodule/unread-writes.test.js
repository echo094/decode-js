// The stores into variables no code reads, and the declarations no code mentions, removed last:
// hand-written sources, some in the fymodule template (an outer function proving its global
// object, the bound `call` `n`, the slot array `l` with the captured `call` and `bind`), decoded
// with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { removeUnreadWrites } from '../../../src/vm/fymodule/unread-writes.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.unread }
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

test('a function bound only into a slot no code reads goes, with what only it read', () => {
  const { code, census } = decoded(
    outer(`var T = ["alpha", "beta"];
  function G(i) {
    return T[i];
  }
  l[73] = n(l[72], null, l[71], G, null);
  RESULT = ["kept"];`),
  )
  expect(census).toMatchObject({ writes: 1, values: 0 })
  expect(code).not.toContain('Function_prototype_bind, G')
  expect(code).not.toContain('function G')
  expect(code).not.toContain('"alpha"')
  expect(code).toContain('RESULT = ["kept"];')
})

test('an unread write whose value can run code keeps the value', () => {
  const { code, census } = decoded(`function f(o, hits) {
  var t;
  t = o.k;
  return hits.length;
}
var hits = [];
RESULT = [f({ get k() { hits.push(1); return 2; } }, hits)];`)
  expect(census).toEqual({
    writes: 0,
    values: 1,
    declarations: 1,
    parameters: 0,
  })
  expect(code).toContain('o.k;')
  expect(code).not.toMatch(/\bt\b/)
})

test('an unread write used as a value is that value', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  (t = o)[1] = 0;
  return o;
}
RESULT = f([5, 6]);`)
  expect(census).toEqual({
    writes: 0,
    values: 1,
    declarations: 1,
    parameters: 0,
  })
  expect(code).toContain('o[1] = 0;')
})

// After the last host run: the values left of two unread writes are two literals, joined here.
test('string literals the reduced writes leave joined by + are one literal', () => {
  const { code } = decoded(`function f(o) {
  var a, b, s;
  s = (a = "as") + (b = "yn");
  o[s] = 1;
  return o;
}
RESULT = f({});`)
  expect(code).toContain('o.asyn = 1;')
})

test('a function holding a direct eval keeps its unread writes', () => {
  const { code, census } = decoded(`function f() {
  var t;
  t = 1;
  return eval("t");
}
RESULT = f();`)
  expect(census).toEqual({
    writes: 0,
    values: 0,
    declarations: 0,
    parameters: 0,
  })
  expect(code).toContain('t = 1;')
})

test('a variable of the program scope keeps its unread writes', () => {
  const { code, census } = decoded(`var g;
g = 1;
RESULT = 2;`)
  expect(census).toEqual({
    writes: 0,
    values: 0,
    declarations: 0,
    parameters: 0,
  })
  expect(code).toContain('g = 1;')
})

test('a variable written by a compound assignment keeps its writes', () => {
  const { code, census } = decoded(`function f(o, hits) {
  var t;
  t = o;
  t += 1;
  return hits.length;
}
var hits = [];
RESULT = [f({ valueOf() { hits.push(1); return 1; } }, hits)];`)
  expect(census).toEqual({
    writes: 0,
    values: 0,
    declarations: 0,
    parameters: 0,
  })
  expect(code).toContain('t += 1;')
})

test('a write in a logical whose quiet right side went first waits for the next round', () => {
  const { code, census } = decoded(`function f(o) {
  var b, a;
  (a = o.k) && (b = 1);
  return o.k;
}
RESULT = [f({ k: 3 })];`)
  expect(census).toEqual({
    writes: 1,
    values: 1,
    declarations: 2,
    parameters: 0,
  })
  expect(code).toContain('o.k;')
  expect(code).not.toMatch(/\b[ab]\b/)
})

test('an unread write of a lexical name read before its declaration keeps the read', () => {
  // The read throws a ReferenceError, which the catch observes.
  const { code, census } = decoded(`function f() {
  var t;
  try {
    t = y;
  } catch (error) {
    return "threw";
  }
  let y = 1;
  return "ran";
}
RESULT = [f()];`)
  expect(census).toEqual({
    writes: 0,
    values: 1,
    declarations: 1,
    parameters: 0,
  })
  expect(code).toMatch(/try \{\s*y;\s*\}/)
})

test("an unread write of a catch clause's parameter goes", () => {
  const { code, census } = decoded(`function f() {
  var t;
  try {
    throw 1;
  } catch (error) {
    t = error;
  }
  return 2;
}
RESULT = [f()];`)
  expect(census).toEqual({
    writes: 1,
    values: 0,
    declarations: 1,
    parameters: 0,
  })
  expect(code).toMatch(/catch \(error\) \{\}/)
})

test('an unread write of a lexical name read after its declaration goes', () => {
  const { code, census } = decoded(`function f() {
  let y = [2];
  var t;
  t = y;
  return y[0];
}
RESULT = [f()];`)
  expect(census).toEqual({
    writes: 1,
    values: 0,
    declarations: 1,
    parameters: 0,
  })
  expect(code).not.toMatch(/\bt\b/)
})

// A string recipe array `decodeStringRecipes` proved: once its joiner calls fold, the joiner `qr`
// (held by its own name, as the program's are) is read by nothing, and then the array `R`, whose
// element writes count as its writes, as its entries' pushes (`t0[P](…)`, `(t1 = [])[P](…)`)
// count as theirs: the whole write, the element writes, the fresh arrays and their pushes go. A
// call left, its argument a parameter, keeps the joiner and so the array whole.
test('a recipe array nothing reads goes with its entries', () => {
  const source = (use) => `(function () {
  var Yl = Function.prototype.call, n = Yl.bind(Yl);
  var K = "slice", y = "length", P = "push";
  var R, t0, t1, qr, use;
  qr = function qr(i) {
    var e, o, k, x;
    e = R[i]; o = ""; k = 0;
    while (k < e[y]) { x = e[k]; o = o + (x[K] ? x : n(qr, null, x)); k++; }
    return o;
  };
  R = [];
  R[0] = ["al"];
  t0 = []; t0[P](0, "pha"); R[1] = t0;
  (t1 = [])[P](1, "!"); R[2] = t1;
  ${use}
})();`
  const gone = decoded(
    source(
      'use = function () { var s; s = n(qr, null, 2); return s; }; RESULT = [use()];',
    ),
  ).code
  expect(gone).toContain('return "alpha!";')
  expect(gone).not.toMatch(/\bR\b|\bt[01]\b|\bqr\b|"push"/)
  const kept = decoded(
    source(
      'use = function (i) { var s; s = n(qr, null, i); return s; }; RESULT = [use(2)];',
    ),
  ).code
  expect(kept).toContain('R[2] = t1;')
  expect(kept).toContain('(t1 = []).push(1, "!");')
  expect(kept).toContain('t0.push(0, "pha");')
})

// The fymodule shape (`yl`): an entry read into a copy the recipes stage keeps, the program's name
// written twice; once nothing reads the name, the decided read runs nothing and the array goes.
test('a recipe array whose decided entry read alone is left goes with it', () => {
  const source = (index, param) => `(function () {
  var Yl = Function.prototype.call, n = Yl.bind(Yl);
  var K = "slice", y = "length", P = "push";
  var R, t0, t1, qr, use;
  qr = function qr(i) {
    var e, o, k, x;
    e = R[i]; o = ""; k = 0;
    while (k < e[y]) { x = e[k]; o = o + (x[K] ? x : n(qr, null, x)); k++; }
    return o;
  };
  R = [];
  R[0] = ["al"];
  t0 = []; t0[P](0, "pha"); R[1] = t0;
  (t1 = [])[P](1, "!"); R[2] = t1;
  use = function (${param}) {
    var T, s, v, w;
    T = R[${index}];
    s = T;
    v = T[0];
    s = 1;
    w = n(qr, null, 2);
    return v + w;
  };
  RESULT = [use(0)];
})();`
  const { code: gone, census } = decoded(source('0', ''))
  expect(gone).toContain('return "alalpha!";')
  expect(gone).not.toMatch(/\bR\b|\bt[01]\b|\bqr\b|"push"/)
  expect(census.writes).toBeGreaterThan(0)
  // The control: the read's index a parameter, so no fold decides it; the array stays.
  const kept = decoded(source('i', 'i')).code
  expect(kept).toContain('R[0] = ["al"];')
  expect(kept).toMatch(/R\[i\]/)
})

test('a bare read of a var goes, and the holder it read with it', () => {
  const { code } = decoded(`function f(p) {
  var h, y;
  h = void 0;
  y = [p * 2, p];
  if (p > 2) y.push(1);
  h;
  return [y, y];
}
RESULT = [f(3), f(1)];`)
  expect(code).not.toMatch(/\bh\b/)
  expect(code).toContain('return [y, y];')
})

test('a copy the unread writes leave folds in the rounds after them', () => {
  const source = `function f(p) {
  var a, b, c;
  c = p + 1;
  a = b = c;
  return [a * 2, a * 3, c];
}
RESULT = f(3);`
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  expect(census.afterUnread).toMatchObject({ rounds: 1, copies: 1 })
  expect(code).toContain('return [c * 2, c * 3, c];')
  expect(code).not.toMatch(/\b[ab]\b/)
})

test("the backend's lets no code reads go as a var does, another let stays", () => {
  // The slot program's backend declares its variables as `let`s at the function body's top, each
  // marked with its register: `s` a slot, `q` a temporary; `r` is no variable of the backend.
  const source = `function f(o) {
  let s, q, r;
  s = 1;
  q = 2;
  r = o.b;
  return o.c;
}
RESULT = f({ a: 1, b: 2, c: 3 });`
  const ast = parse(source)
  t.traverseFast(ast, (node) => {
    const mark = { frame: 0, register: 0, web: 1 }
    if (t.isVariableDeclarator(node) && node.id.name === 's')
      node.id.extra = { fymoduleRegister: mark, fymoduleSlot: mark }
    if (t.isVariableDeclarator(node) && node.id.name === 'q')
      node.id.extra = { fymoduleRegister: mark }
  })
  const census = removeUnreadWrites(ast, [])
  const { code } = generate(ast)
  expect(census).toEqual({
    writes: 2,
    values: 0,
    declarations: 2,
    parameters: 0,
  })
  expect(code).not.toMatch(/\b[sq]\b/)
  expect(code).toContain('r = o.b;')
  expect(run(code)).toEqual(run(source))
})
