// The built-ins an outer function captures into its slot array (written as variables by the slot
// program first),
// recovered as variables of their own where a read is determined: hand-written sources in the
// fymodule template, decoded with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { recoverBuiltinCaptures } from '../../../src/vm/fymodule/builtin-captures.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const outer = (body) => `!function () {
  var k = null;
  if ("undefined" != typeof globalThis) k = globalThis;else if ("undefined" != typeof global) k = global;else if ("undefined" != typeof self) k = self;else {
    if ("undefined" == typeof window) throw new Error("Unable to detect global object.");
    k = window;
  }
  var l = [];
  ${body}
}();`

const decoded = (body) => {
  const source = outer(body)
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.builtins }
}

test('a capture and the reads after it become one variable, its slot write dropped', () => {
  const { code, census } = decoded(`l[1] = k["Array"]["prototype"]["push"];
  var a = [];
  l[1]["call"](a, 1), l[1]["call"](a, 2);
  l[1] = 0;
  RESULT = [a, l[1]];`)
  expect(census).toEqual({ captures: 1, reads: 2, dropped: 1, kept: 0 })
  expect(code).toContain('var Array_prototype_push = k.Array.prototype.push;')
  expect(code).toMatch(
    /Array_prototype_push\.call\(a, 1\);\s*Array_prototype_push\.call\(a, 2\);/,
  )
  expect(code).not.toMatch(/__recovered_r_0_1 = Array_prototype_push/)
})

test('a bound call of a captured call is a capture of its own', () => {
  const { code, census } = decoded(`l[2] = k["Function"]["prototype"]["call"];
  l[3] = l[2]["bind"](l[2]);
  var add = function (x) { return this + x; };
  RESULT = [(0, l[3])(add, 1, 2), (0, l[3])(add, 3, 4)];`)
  expect(census).toMatchObject({ captures: 2, reads: 4 })
  expect(code).toContain(
    'var bound_Function_prototype_call = Function_prototype_call.bind(Function_prototype_call);',
  )
})

test('a read after another write of the slot is not the capture', () => {
  // The write is conditional, so the read after it may read either value: one web, not split.
  const { code, census } = decoded(`l[1] = k["Math"]["max"];
  var m = (0, l[1])(1, 2);
  Math.random() < 2 && (l[1] = function () { return 7; });
  RESULT = [m, (0, l[1])()];`)
  expect(census).toEqual({ captures: 1, reads: 1, dropped: 0, kept: 1 })
  expect(code).toContain('m = Math_max(1, 2);')
  expect(code).toMatch(/RESULT = \[m, __recovered_r_0_1\(\)\];/)
})

test('a read in a nested function keeps the slot write', () => {
  const { code, census } = decoded(`l[1] = k["Math"]["max"];
  var m = (0, l[1])(1, 2);
  var f = function () { return (0, l[1])(3, 4); };
  RESULT = [m, f()];`)
  expect(census).toEqual({ captures: 1, reads: 1, dropped: 0, kept: 1 })
  expect(code).toContain('__recovered_r_0_1 = Math_max;')
  expect(code).toContain('return __recovered_r_0_1(3, 4);')
})

test('a slot a nested function writes is left as it is', () => {
  const { code, census } = decoded(`l[1] = k["Math"]["max"];
  var set = function () { l[1] = k["Math"]["min"]; };
  var m = (0, l[1])(1, 2);
  set();
  RESULT = [m, (0, l[1])(1, 2)];`)
  expect(census).toEqual({ captures: 0, reads: 0, dropped: 0, kept: 0 })
  expect(code).toContain('__recovered_r_0_1 = k.Math.max;')
})

test('a slot variable the body declares by let belongs to the outer function', () => {
  // The slot program's backend declares its registers as `let`s at the body's top.
  const source = `!function () {
  let s;
  var k = null;
  if ("undefined" != typeof globalThis) k = globalThis;else if ("undefined" != typeof global) k = global;else if ("undefined" != typeof self) k = self;else {
    if ("undefined" == typeof window) throw new Error("Unable to detect global object.");
    k = window;
  }
  s = k["Array"]["prototype"]["push"];
  var a = [];
  s["call"](a, 1);
  RESULT = a;
}();`
  const ast = parse(source, { sourceType: 'script' })
  t.traverseFast(ast, (node) => {
    if (t.isVariableDeclarator(node) && t.isIdentifier(node.id, { name: 's' }))
      node.id.extra = { fymoduleSlot: true }
  })
  const { census } = recoverBuiltinCaptures(ast)
  const code = generate(ast).code
  expect(census).toEqual({ captures: 1, reads: 1, dropped: 1, kept: 0 })
  expect(code).toContain(
    'var Array_prototype_push = k["Array"]["prototype"]["push"];',
  )
  expect(run(code)).toEqual(run(source))
})
