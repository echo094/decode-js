// The slot program's statements as control (`writeSlotProgram`): hand-written programs in the
// fymodule template's shape, each written in place by the backend and run against its original.
import { test, expect } from 'vitest'
import { decoded, write } from './slot-program-harness.js'

test('if and else on slots and host values', () => {
  decoded(`!function () {
  var l = [], h = 0;
  l[0] = 3;
  if (l[0] > 2) {
    l[1] = "big";
    if (h) l[2] = 1; else l[2] = 2;
  } else l[1] = "small";
  if (!h) l[3] = l[1] + l[2];
  RESULT = [l[1], l[2], l[3]];
}();`)
})

test('while, do-while and for loops with break and continue', () => {
  decoded(`!function () {
  var l = [];
  l[0] = 0;
  l[1] = [];
  while (l[0] < 10) {
    l[0]++;
    if (l[0] % 2) continue;
    if (l[0] > 7) break;
    l[1].push(l[0]);
  }
  l[2] = 0;
  do l[2] += 3; while (l[2] < 10);
  for (var i = 0, s = 0; i < 4; i++) {
    if (i === 1) continue;
    l[3] = s += i;
  }
  RESULT = [l[0], l[1], l[2], l[3], i];
}();`)
})

test('a labeled continue and break reach the outer loop', () => {
  decoded(`!function () {
  var l = [];
  l[0] = [];
  outer: for (l[1] = 0; l[1] < 3; l[1]++)
    for (l[2] = 0; l[2] < 3; l[2]++) {
      if (l[2] === 1) continue outer;
      if (l[1] === 2) break outer;
      l[0].push(l[1] * 10 + l[2]);
    }
  RESULT = [l[0], l[1], l[2]];
}();`)
})

test('a host statement control leaves is lowered, its test host code', () => {
  // As a host block, the `continue` would skip the loop's update, which is the model's own.
  decoded(`!function () {
  var l = [], skip = 1;
  l[1] = 0;
  for (l[0] = 0; l[0] < 4; l[0]++) {
    if (l[0] === skip) continue;
    l[1] += l[0];
  }
  RESULT = [l[0], l[1]];
}();`)
})

test('try and catch: the caught value is the catch parameter, unread or read', () => {
  decoded(`!function () {
  var l = [];
  l[0] = "start";
  try {
    l[1] = null;
    l[2] = l[1].x;
  } catch (e) {
    l[0] = e instanceof TypeError;
  }
  try {
    l[3] = 1;
  } catch (e) {
    l[3] = 2;
  }
  RESULT = [l[0], l[3]];
}();`)
})

test("a labeled try left from its catch by break, the catch parameter shadowing the root's array", () => {
  decoded(`!function () {
  var l = [];
  l[0] = 0;
  l: try {
    l[1] = JSON.parse("{");
  } catch (l) {
    l[0] = 1;
    break l;
  }
  RESULT = [l[0], l[1]];
}();`)
})

test("a break out of a try body pops its handler: a later throw is not that catch's", () => {
  const source = `!function () {
  var l = [];
  l[0] = [];
  for (l[1] = 0; l[1] < 3; l[1]++) {
    try {
      if (l[1] === 1) break;
      l[0].push(l[1]);
    } catch (e) {
      l[0].push("caught");
    }
  }
  try {
    l[2] = null;
    l[2].x;
  } catch (e) {
    l[0].push("outer");
  }
  RESULT = l[0];
}();`
  const code = decoded(source)
  expect(code).toMatch(/try \{/)
})

test('a finally and a return inside a try body refuse', () => {
  for (const body of [
    'try { l[0] = 1; } finally { l[1] = 2; }',
    'var f = function () { var v = []; try { v[0] = 1; return v[0]; } catch (e) {} };',
  ]) {
    const { ok, diagnostic } = write(`!function () {
  var l = [];
  ${body}
  RESULT = l[0];
}();`)
    expect(ok).toBe(false)
    expect(diagnostic.code).toBe('slot-program-statement')
  }
})

test("a try's catch register is its own: a temporary after the try is no handler register", () => {
  const code = decoded(`!function () {
  var l = [];
  l[1] = "a,b";
  try {
    l[2] = JSON.parse("{");
  } catch (e) {
    l[2] = e instanceof SyntaxError;
  }
  l[0] = l[1].indexOf(",", 90);
  RESULT = [l[0], l[2]];
}();`)
  // The temporaries after the try fold or go, as in a function with no try: no method name or
  // result is stored before its one use.
  expect(code).toMatch(/RESULT"\] = \["a,b"\["indexOf"\]\(",", 90\), /)
  expect(code).not.toMatch(/= "indexOf";|= void 0;/)
})
