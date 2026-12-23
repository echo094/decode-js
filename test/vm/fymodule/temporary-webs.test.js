// The variables split into their webs: hand-written functions reusing one variable for unrelated
// values, decoded with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { markSwitched } from '../../../src/vm/fymodule/dispatcher/slot-switch.js'
import { splitTemporaryWebs } from '../../../src/vm/fymodule/temporary-webs.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.webs }
}

const codes = (refusals) => refusals.map(({ code }) => code)

test('a host variable reused for two values becomes two variables', () => {
  const { code, census } = decoded(`function f(a) {
  var t;
  t = a + 1;
  var x = t * 2;
  t = "s" + a;
  return [x, t, t];
}
RESULT = f(3);`)
  expect(census).toEqual({ variables: 1, webs: 1, refusals: [] })
  // The first web folds into its one use, the declaration after it.
  expect(code).toContain('var x = (a + 1) * 2;')
  expect(code).toContain('t_2 = "s" + a;')
  expect(code).toContain('return [x, t_2, t_2];')
})

test('a value carried around a loop stays one variable', () => {
  const { code, census } = decoded(`function f(n) {
  var s, i;
  s = 0;
  i = 0;
  while (i < n) { s = s + i; i++; }
  return s;
}
RESULT = f(4);`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
  expect(code).toContain('s = s + i;')
})

test('a value one branch writes and the join reads stays with the value before', () => {
  const { code, census } = decoded(`function f(a) {
  var x = 1;
  if (a > 0) x = 2;
  var y = x;
  x = "late";
  return [y, x, x];
}
RESULT = [f(0), f(1)];`)
  expect(census).toEqual({ variables: 1, webs: 1, refusals: [] })
  expect(code).toContain('if (a > 0) x = 2;')
  expect(code).toContain('x_2 = "late";')
})

test('a write in a try that its catch reads joins the value the catch may see', () => {
  const { code, census } = decoded(`function f(a) {
  var x = "before";
  try { x = a.missing.deeper; } catch (e) { return [x]; }
  return [x];
}
RESULT = [f({}), f({ missing: { deeper: 1 } })];`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
  expect(code).toContain('return [x];')
})

// The write no use reads is a web of its own: the variable holds no value besides the uses'. Its
// write, inert and read by nothing, then goes with the unread writes.
test('a write no use reads gets a name of its own', () => {
  const { code, census } = decoded(`function f(a) {
  var x = null;
  if (a) x = 1; else x = 2;
  return [x];
}
RESULT = [f(0), f(1)];`)
  expect(census).toEqual({ variables: 1, webs: 1, refusals: [] })
  expect(code).toContain('var x;')
  expect(code).not.toContain('null')
})

test('a parameter keeps its name for the value passed in', () => {
  const { code, census } = decoded(`function f(a) {
  var y = a * 2;
  a = "other";
  return [y, a, a];
}
RESULT = f(3);`)
  expect(census).toEqual({ variables: 1, webs: 1, refusals: [] })
  expect(code).toContain('var y = a * 2;')
  expect(code).toContain('a_2 = "other";')
})

test('a parameter of a function reading arguments is not split', () => {
  const { census } = decoded(`function f(a) {
  var y = a * 2;
  a = "other";
  return [y, a, arguments[0]];
}
RESULT = f(3);`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
})

test('a variable a nested function reads is not split', () => {
  const { code, census } = decoded(`function f() {
  var t;
  t = 1;
  var g = function () { return t; };
  var r = g();
  t = 2;
  return [r, g()];
}
RESULT = f();`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
  expect(code).toContain('t = 2;')
})

// A `let` of the function's body that nothing mentions before it is the function's variable, as a
// `var` is; its new names join its own declaration.
test('a let of the function body reused for two values becomes two variables', () => {
  const { code, census } = decoded(`function f(a) {
  let x;
  x = a + 1;
  var y = x * 2;
  x = "s" + a;
  return [y, x, x];
}
RESULT = f(3);`)
  expect(census).toEqual({ variables: 1, webs: 1, refusals: [] })
  expect(code).toContain('let x, x_2;')
  expect(code).toContain('return [y, x_2, x_2];')
})

test('a let of an inner block is not split', () => {
  const { census } = decoded(`function f(a) {
  if (a) {
    let x;
    x = a + 1;
    var y = x * 2;
    x = "s" + a;
    return [y, x, x];
  }
  return [];
}
RESULT = f(3);`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
})

test('a let a nested function reads is not split', () => {
  const { code, census } = decoded(`function f() {
  let v;
  v = [];
  v[0] = 1;
  var g = function () { return v[0]; };
  var r = g();
  v = [2];
  return [r, g()];
}
RESULT = f();`)
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
  expect(code).toContain('v = [2];')
})

test.each([
  ['a direct eval', 'return [eval("x")];', 'webs-dynamic-scope'],
  [
    'a try with a finally',
    'try { x = 3; } finally { x = 4; } return [x];',
    'webs-construct',
  ],
])('a function holding %s is left as it is', (_, tail, code) => {
  const { code: out, census } = decoded(`function f() {
  var x = 1;
  var y = x;
  x = 2;
  ${tail}
}
RESULT = f();`)
  expect(codes(census.refusals)).toEqual([code])
  expect(out).not.toMatch(/\bx_2\b/)
})

// A loop written as one switch level, as the slot program's refusal leaves one: case 0 writes `x`
// twice, case 1 reads the second value, a value that reaches it only through the state transfer;
// the read after the loop sees the loop's last write, not the `x = 5` before it.
test('the variables a switched loop names are kept', () => {
  const source = `function f() {
  var x, s, y;
  x = 1;
  y = [x, x];
  x = 5;
  for (s = 0; void 0 !== s;) {
    switch (1 & s) {
      case 0: x = 2; y.push(x * x); x = "a"; s = 1; break;
      case 1: y.push(x + x); s = void 0; break;
    }
  }
  y.push(x);
  return y;
}
RESULT = f();`
  const ast = parse(source, { sourceType: 'script' })
  t.traverseFast(ast, (node) => {
    if (t.isForStatement(node))
      markSwitched(node, { state: node.init.left, initial: 0 }, 1)
  })
  const census = splitTemporaryWebs(ast)
  const code = generate(ast).code
  expect(census).toEqual({ variables: 0, webs: 0, refusals: [] })
  expect(code).not.toMatch(/\bx_2\b/)
  expect(run(code)).toEqual(run(source))
})

test("the backend's variables are left out, a host variable split", () => {
  const source = `function f(o) {
  let r;
  var x;
  r = o.a; x = o.a;
  var p = [r, r, x, x];
  r = o.b; x = o.b;
  return [p, r, r, x, x];
}
RESULT = f({ a: 1, b: 2 });`
  const ast = parse(source, { sourceType: 'script' })
  const census = splitTemporaryWebs(ast, new Set(['r']))
  const code = generate(ast).code
  expect(census).toMatchObject({ variables: 1, webs: 1, refusals: [] })
  expect(code).toMatch(/\bx_2 = o\.b\b/)
  expect(code).not.toMatch(/\br_2\b/)
  expect(run(code)).toEqual(run(source))
})
