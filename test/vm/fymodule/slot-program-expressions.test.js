// The slot program's expressions as operations (`writeSlotProgram`): hand-written programs in the
// fymodule template's shape, each written in place by the backend and run against its original.
import { test, expect } from 'vitest'
import { decoded, write } from './slot-program-harness.js'
import { generate } from '@babel/generator'
import { parse } from '@babel/parser'

test('slots, literals and host variables become registers and host writes', () => {
  const code = decoded(`!function () {
  var l = [], x = 2, y;
  l[0] = 3;
  l[1] = l[0] * x + 1;
  y = l[1] - 1;
  var z = l[1];
  RESULT = [l[0], l[1], x, y, z];
}();`)
  expect(code).toContain('y = ')
})

test('a register operand is read before a later operand writes it', () => {
  decoded(`!function () {
  var l = [];
  l[1] = 1;
  l[2] = l[1] + (l[1] = 5);
  l[3] = [l[1], (l[1] = 7), l[1]];
  RESULT = [l[1], l[2], l[3]];
}();`)
})

test('a captured register is read before a later call writes it', () => {
  decoded(`!function () {
  var l = [];
  l[3] = 1;
  l[4] = function () { l[3] = 10; return 2; };
  var f = l[4];
  l[5] = l[3] + f();
  RESULT = [l[3], l[5]];
}();`)
})

test('an assignment to an undeclared name writes the global; a declared one its variable', () => {
  const code = decoded(`!function () {
  var l = [], local;
  l[0] = 4;
  G = l[0];
  local = l[0] + 1;
  RESULT = [G, local, typeof UNDECLARED];
}();`)
  // The same in sloppy code either way: the forms tell them apart.
  expect(code).toContain('globalThis["G"] = ')
  expect(code).toMatch(/\blocal = /)
})

test('updates write the old value as a number, then store it plus or minus one', () => {
  decoded(`!function () {
  var l = [], s = "5", o = { n: "2" };
  l[0] = "7";
  l[1] = l[0]++;
  l[2] = s--;
  l[3] = o.n++;
  l[4] = ++l[0];
  s++;
  l[5] = [l[0], s, o.n];
  RESULT = [l[1], l[2], l[3], l[4], l[5]];
}();`)
})

test('compound assignments read their target before the right side', () => {
  decoded(`!function () {
  var l = [], h = 1, o = { k: 2 };
  l[0] = 3;
  l[0] += (l[0] = 10, 1);
  h |= l[0];
  o.k *= l[0];
  o["k"] -= 1;
  RESULT = [l[0], h, o.k];
}();`)
})

test('a compound member write goes to the object and key read before its right side writes their slots', () => {
  decoded(`!function () {
  var l = [];
  l[0] = { x: 1 };
  l[1] = l[0];
  l[0].x += (l[0] = { x: 50 }, 2);
  l[2] = { a: 1, b: 10 };
  l[3] = "a";
  l[2][l[3]] += (l[3] = "b", 5);
  RESULT = [l[0], l[1], l[2], l[3]];
}();`)
})

test('a compound member write goes to the object read before a call on its right side replaces it', () => {
  decoded(`!function () {
  var l = [];
  l[0] = { x: 1 };
  l[1] = l[0];
  var swap = function () { l[0] = { x: 50 }; return 2; };
  l[0].x += swap();
  RESULT = [l[0], l[1]];
}();`)
})

test('a slot is written once its value is finished: the value still reads the slot', () => {
  decoded(`!function () {
  var l = [];
  l[0] = 5;
  l[0] = l[0]--;
  l[1] = 0;
  l[2] = 3;
  l[1] = l[2] && l[1];
  l[3] = { a: 1 };
  l[4] = l[3];
  l[3] = l[3].a += 1;
  l[5] = 2;
  l[5] = l[0] ? l[5]++ : 0;
  RESULT = [l[0], l[1], l[2], l[3], l[4], l[5]];
}();`)
})

test('a slot is written once its value is finished: a function it calls reads the slot, a throw keeps it', () => {
  decoded(`!function () {
  var l = [];
  var read = function () { return l[0]; };
  var fail = function () { throw 1; };
  l[0] = 1;
  l[1] = 7;
  l[0] = l[1] && read();
  l[2] = 4;
  try { l[2] = l[1] && fail(); } catch (e) { l[3] = l[2]; }
  RESULT = [l[0], l[1], l[2], l[3]];
}();`)
})

test('a method call passes its object as this', () => {
  decoded(`!function () {
  var l = [];
  l[0] = { k: 5, m: function (a) { return this.k + a; } };
  l[1] = l[0].m(1);
  l[2] = l[0]["m"](l[1]);
  RESULT = [l[1], l[2]];
}();`)
})

test('conditional and logical values are written as their operators', () => {
  const code = decoded(`!function () {
  var l = [];
  var a = 0, b = "b";
  l[1] = a ? "yes" : "no";
  l[2] = a && b;
  l[3] = a || b;
  RESULT = [l[1], l[2], l[3]];
}();`)
  expect(code).toMatch(/\? "yes" : "no"/)
  expect(code).toMatch(/&&/)
  expect(code).toMatch(/\|\|/)
})

test('a nested frame reads and writes the root slots it captures, through a frame between', () => {
  decoded(`!function () {
  var l = [];
  l[0] = 1;
  var outer = function (a) {
    return function (b) {
      l[0] = l[0] + a + b;
      return l[0];
    };
  };
  var f = outer(2);
  l[1] = f(3);
  l[2] = f(4);
  RESULT = [l[0], l[1], l[2]];
}();`)
})

test("a nested frame's own slots, parameters and this", () => {
  decoded(`!function () {
  var l = [];
  l[0] = { k: 3 };
  l[0].f = function (a, b) {
    var v = [];
    v[0] = this.k;
    v[1] = v[0] * a + b;
    return v[1];
  };
  RESULT = l[0].f(2, 1);
}();`)
})

test("a nested frame's rest parameter stays its host name", () => {
  const code = decoded(`!function () {
  var l = [];
  l[0] = function (a, ...rest) {
    var v = [];
    v[0] = a + rest.length;
    return v[0];
  };
  var f = l[0];
  RESULT = f(10, 1, 2);
}();`)
  expect(code).toContain('function (a, ...rest)')
})

test('arrays, objects, new, typeof, delete, void, sequences and a regular expression', () => {
  decoded(`!function () {
  var l = [], o = { a: 1, b: 2 };
  l[0] = [1, "a", null];
  l[1] = { x: l[0][0], "y z": 2 };
  l[2] = new Array(l[1].x + 2).length;
  l[3] = typeof l[2];
  l[4] = delete o[l[0][1]];
  l[5] = void l[3];
  l[6] = (l[7] = 1, l[7] + 1);
  l[8] = /a+/g.test("caaa" + l[3]);
  RESULT = [l[0], l[1], l[2], l[3], l[4], o, l[5] === undefined, l[6], l[8]];
}();`)
})

test('a form not lowered refuses the stage and leaves the program as it was', () => {
  const source = `!function () {
  var l = [];
  l[0] = [1, 2];
  l[1] = Math.max(...l[0]);
  RESULT = l[1];
}();`
  const { ok, diagnostic, code } = write(source)
  expect(ok).toBe(false)
  expect(diagnostic.code).toBe('slot-program-expression')
  expect(code).toBe(generate(parse(source)).code)
})
