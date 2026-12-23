// The slot program's record (`readSlotProgram`): admission, frames, registers and captures, read
// on hand-written sources in the fymodule template's shape. Nothing is rewritten here.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import * as t from '@babel/types'
import { readSlotProgram } from '../../../src/vm/fymodule/slot-program/frames.js'
import { declines } from '../../../src/vm/decline.js'

const { accepted, refused } = declines('fymodule-frontend')

const read = (source) => {
  const ast = parse(source, { sourceType: 'script' })
  try {
    return { ast, ...accepted(readSlotProgram(ast)) }
  } catch (error) {
    return { ast, ...refused(error) }
  }
}

// A frame's function by the name it is assigned to or declared as.
const nameOf = (node, ast) => {
  if (node.id) return node.id.name
  let found = '(root)'
  t.traverseFast(ast, (parent) => {
    if (t.isVariableDeclarator(parent) && parent.init === node)
      found = parent.id.name
    if (t.isAssignmentExpression(parent) && parent.right === node)
      found = parent.left.name
  })
  return found
}

const program = `!function () {
  var l = [];
  l[0] = 1;
  l[2] = 3;
  var helper = function (x) { return x + 1; };
  var between = function () {
    return function f(a) {
      var v = [];
      v[0] = a;
      v[1] = l[2] + v[0];
      return helper(v[1]);
    };
  };
  RESULT = between()(4);
}();`

test('the frames are the root, the slot owners and every function between them', () => {
  const { ok, result, ast } = read(program)
  expect(ok).toBe(true)
  expect(result.frames.map(({ node }) => nameOf(node, ast))).toEqual([
    '(root)',
    'between',
    'f',
  ])
  expect(result.frames.map(({ parent }) => parent)).toEqual([null, 0, 1])
})

test('a function reaching only an enclosing slot is a frame, and so is every function around it', () => {
  const { result, ast } = read(`!function () {
  var l = [];
  l[0] = 5;
  var outer = function () {
    return function reader() { return l[0]; };
  };
  RESULT = outer()();
}();`)
  expect(result.frames.map(({ node }) => nameOf(node, ast))).toEqual([
    '(root)',
    'outer',
    'reader',
  ])
})

test("each slot is a register of its array's frame", () => {
  const { result } = read(program)
  const [root, , f] = result.frames
  expect(root.arrays).toEqual([{ name: 'l', base: 0 }])
  expect(root.registerCount).toBe(3)
  expect(f.arrays).toEqual([{ name: 'v', base: 0 }])
  expect(f.registerCount).toBe(2)
  const registers = [...result.members.values()]
  expect(registers).toContainEqual({ frame: 0, register: 2 })
  expect(registers).toContainEqual({ frame: 2, register: 1 })
})

test('a slot of an enclosing frame is captured by every frame between', () => {
  const { result } = read(program)
  expect(result.frames.map(({ captures }) => captures)).toEqual([
    [],
    [{ frame: 0, register: 2 }],
    [{ frame: 0, register: 2 }],
  ])
})

test('two arrays of one function take consecutive registers', () => {
  const { result } = read(`!function () {
  var l = [], w = [];
  l[1] = 1;
  w[0] = l[1];
  RESULT = w[0];
}();`)
  expect(result.frames[0].arrays).toEqual([
    { name: 'l', base: 0 },
    { name: 'w', base: 2 },
  ])
  expect(result.frames[0].registerCount).toBe(3)
})

test('the stage refuses whole when an array is read other than by a literal index', () => {
  const { ok, diagnostic } = read(`!function () {
  var l = [];
  l[0] = 1;
  var f = function (k) { var v = []; v[0] = 2; return v[k]; };
  RESULT = f(0) + l[0];
}();`)
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe('slot-array-escapes')
})

// Each way an array is observable other than by a literal index refuses the whole stage, the
// array in a function the root calls.
test.each([
  [
    'passed on',
    'var v = []; v[0] = 1; return [v].length;',
    'slot-array-escapes',
  ],
  [
    'a slot called as its method',
    'var v = []; v[0] = function () { return this.length; }; return v[0]();',
    'slot-array-this',
  ],
  [
    'a slot deleted',
    'var v = []; v[0] = 1; delete v[0]; return [v[0]];',
    'slot-array-delete',
  ],
  [
    'an element in its literal',
    'var v = [7]; return v[0];',
    'slot-array-elements',
  ],
  [
    'made in a block',
    'if (a === 0) { var v = []; v[0] = 1; return v[0]; }',
    'slot-array-place',
  ],
  [
    'a direct eval',
    'var v = []; v[0] = 1; return eval("v[0]");',
    'slot-array-dynamic-scope',
  ],
  [
    'declared again',
    'var v = []; v[0] = 1; var v; return v[0];',
    'slot-array-declaration',
  ],
  [
    'a slot reached before the array is made',
    'var r; try { v[0] = 1; } catch (e) { r = e.name; } var v = []; return r;',
    'slot-array-before-declaration',
  ],
])('the stage refuses whole when an array is %s', (_, body, code) => {
  const { ok, diagnostic } = read(
    `!function () { RESULT = function (a) { ${body} }(0); }();`,
  )
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe(code)
})

test('an array at the program top level is a global and no slot array', () => {
  const { ok, diagnostic } = read(`var g = [];
g[0] = 1;
RESULT = g[0];`)
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe('slot-program-none')
})

test.each([
  ['a parameter', '!function (a) { var l = []; l[0] = a; RESULT = l[0]; }(1);'],
  ['an argument', '!function () { var l = []; l[0] = 1; RESULT = l[0]; }(1);'],
  [
    'a read of this',
    '!function () { var l = []; l[0] = this; RESULT = 1; }();',
  ],
  [
    'a read of arguments',
    '!function () { var l = []; l[0] = arguments; RESULT = 1; }();',
  ],
  [
    'two owners neither holding the other',
    `function f() { var v = []; v[0] = 1; return v[0]; }
function g() { var w = []; w[0] = 2; return w[0]; }
RESULT = f() + g();`,
  ],
])('the root refuses %s', (_, source) => {
  const { ok, diagnostic } = read(source)
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe('slot-program-root')
})

test("a nested function's this or arguments is not the root's", () => {
  const { ok } = read(`!function () {
  var l = [];
  l[0] = function () { return arguments.length + (this === undefined ? 0 : 1); };
  var g = l[0];
  RESULT = g();
}();`)
  expect(ok).toBe(true)
})
