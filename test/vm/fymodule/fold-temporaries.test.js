// The host temporaries folded into their one use: hand-written functions holding one step of an
// expression in a variable, decoded with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { foldHostTemporaries } from '../../../src/vm/fymodule/fold-temporaries.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.temporaries }
}

test('a chain of temporaries folds into one expression', () => {
  const { code, census } = decoded(`function f(a) {
  var t1, t2, y;
  t1 = a + 1;
  t2 = t1 * 2;
  y = [t2];
  return y;
}
RESULT = f(3);`)
  expect(census).toEqual({ folded: 3, joined: 0, copies: 0 })
  expect(code).toContain('return [(a + 1) * 2];')
  expect(code).not.toMatch(/\bvar\b/)
})

test('a value folds past a local the use reads first', () => {
  const { code } = decoded(`function f(o) {
  var n = 1, t;
  t = o.k;
  return [n, t];
}
RESULT = f({ k: 5 });`)
  expect(code).toContain('return [n, o.k];')
})

test('a member folded into a callee is called without its object as this', () => {
  const { code } = decoded(`function f(o) {
  var t;
  t = o.m;
  return [t()];
}
RESULT = f({ m: function () { return this === undefined || this.m === undefined; } });`)
  expect(code).toContain('return [(0, o.m)()];')
})

test('a value that can run code is kept before a name another function can write', () => {
  const { code, census } = decoded(`function f(o) {
  var g = 1, t;
  o.h = function () { g = 2; };
  t = o.k;
  return [g, t];
}
RESULT = f({ get k() { this.h(); return 5; } });`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a value and a use part that both run code keep their order', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  t = o.k;
  return [o.j, t];
}
var log = [];
f({ get k() { log.push("k"); }, get j() { log.push("j"); } });
RESULT = log;`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a value that can throw is kept before a write the use makes first', () => {
  const { code, census } = decoded(`function f(o) {
  var n = 1, t, y;
  try { t = o.k; y = (n = 2) + t; } catch (e) { return [n]; }
  return [y];
}
RESULT = [f({ get k() { throw 0; } }), f({ k: 3 })];`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a function holding a direct eval is left as it is', () => {
  const { code, census } = decoded(`function f() {
  var t;
  t = 1;
  return [t, eval("t")];
}
RESULT = f();`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = 1;')
})

test('a temporary an if tests and its body reads is kept', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  t = o.k;
  if (t === 1) {
    return [t];
  }
  return 0;
}
RESULT = [f({ k: 1 }), f({ k: 3 })];`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a temporary written as a sequence item folds into the next item', () => {
  const { code, census } = decoded(`function f(a) {
  var t, y;
  t = a + 1, y = t * 2;
  return [y, y];
}
RESULT = f(3);`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('y = (a + 1) * 2;')
})

test('a sequence item read past the next unit is kept, the last item folding into the next statement', () => {
  const { code, census } = decoded(`function f(a) {
  var t, y;
  t = a + 1, y = t * 2;
  return [y, t];
}
RESULT = f(3);`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('t = a + 1;')
  expect(code).toContain('return [t * 2, t];')
})

test('a + of two string literals is one literal', () => {
  const { code, census } = decoded(`function f(o) {
  return [o["group" + "En" + "d"], "a" + "b"];
}
RESULT = f({ groupEnd: 1 });`)
  expect(census).toEqual({ folded: 0, joined: 3, copies: 0 })
  expect(code).toContain('return [o.groupEnd, "ab"];')
})

test('a + with an operand that is no string literal is kept', () => {
  const { code, census } = decoded(`function f(o) {
  return [o + "a" + "b", 1 + "a", "a" + 1];
}
RESULT = f(2);`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('return [o + "a" + "b", 1 + "a", "a" + 1];')
})

test('a temporary folds into the var declaration after it', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  t = o.k;
  var w = t;
  return [w, w];
}
RESULT = f({ k: 5 });`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('var w = o.k;')
})

test('a temporary is kept before a later declarator past a value that runs code', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  t = o.k;
  var a = o.g(), w = t;
  return [a, w, w];
}
RESULT = f({ k: 5, g() { this.k = 6; return 1; } });`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a temporary is kept where its next write may not run', () => {
  const { code, census } = decoded(`function f(o, c) {
  var t, u;
  t = o.k;
  u = [t];
  c && (t = 2);
  return [u, t];
}
RESULT = [f({ k: 1 }, 0), f({ k: 1 }, 1)];`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = o.k;')
})

test('a temporary written in an arm folds into the next item of the arm', () => {
  const { code, census } = decoded(`function f(a, c) {
  var t, u, y;
  y = 0;
  c && (t = a + 1, y = [t]);
  c ? (u = a * 2, y = [u, y]) : y = [y];
  return y;
}
RESULT = [f(3, 0), f(3, 1)];`)
  expect(census).toEqual({ folded: 2, joined: 0, copies: 0 })
  expect(code).toContain('c && (y = [a + 1]);')
  expect(code).toContain('c ? y_2 = [a * 2, y] : y_2 = [y];')
})

test("a write that is an arm's last item is kept", () => {
  const { code, census } = decoded(`function f(a, c) {
  var t, y;
  t = 0;
  c && (y = 1, t = a + 1);
  return [t, y];
}
RESULT = [f(3, 0), f(3, 1)];`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('t = a + 1')
})

test("a temporary written in a return's or a throw's sequence folds into the next item", () => {
  const { code, census } = decoded(`function f(a, c) {
  var t, u, v, w;
  if (c) {
    return u = a * 2, v = u + 1, c && (w = v * 3, [w]);
  }
  try {
    throw t = a + "!", [t];
  } catch (e) {
    return e;
  }
}
RESULT = [f(3, 0), f(3, 1)];`)
  expect(census).toEqual({ folded: 3, joined: 0, copies: 0 })
  expect(code).toContain('return v = a * 2 + 1, c && [v * 3];')
  expect(code).toContain('throw [a + "!"];')
})

test("a write that is a return's last item pairs with no statement after it", () => {
  const { code, census } = decoded(`function f(a) {
  var t;
  if (a) {
    return 0, t = a + 1;
    t = t * 2;
  }
  return t;
}
RESULT = [f(0), f(3)];`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('return 0, a + 1;')
})

test("a temporary that is a sequence's last item, read as the whole item, folds", () => {
  const { code, census } = decoded(`function f(a) {
  var t;
  return t = a + 1, t;
}
RESULT = f(3);`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('return a + 1;')
})

test("a temporary written in a loop's test folds into the next item of the test", () => {
  const { code, census } = decoded(`function f(a) {
  var i, j, c, n, t, u, out = [];
  i = 0;
  while (c = i, n = a.length, t = c < n, t) {
    out.push(a[i]);
    i++;
  }
  for (j = 0; u = j < 2, u; j++) out.push(j);
  return out;
}
RESULT = f([7, 8]);`)
  expect(census).toEqual({ folded: 4, joined: 0, copies: 0 })
  expect(code).toContain('for (i = 0; i < a.length; i++) {')
  expect(code).toContain('for (j = 0; j < 2; j++)')
})

test("a temporary a loop's test writes and code after the loop reads is kept", () => {
  const { code, census } = decoded(`function f(a) {
  var i, t;
  i = 0;
  while (t = i < a, t) i++;
  return [i, t];
}
RESULT = f(3);`)
  expect(census).toEqual({ folded: 0, joined: 0, copies: 0 })
  expect(code).toContain('while (t = i < a, t) i++;')
})

test('a temporary whose only read is the next unit folds past a later write no read sees', () => {
  const { code, census } = decoded(`function f(a, o) {
  var t, y;
  t = 1;
  y = a[t];
  (t = o)[1] = 0;
  return [y, o];
}
RESULT = f([5, 6], [0, 0]);`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('y = a[1];')
})

test('a temporary stepped in place is kept: the step writes it, not its source', () => {
  const { code } = decoded(`function f(p) {
  var t, u;
  t = p;
  u = t++;
  return [u, u, p];
}
RESULT = f(3);`)
  expect(code).toContain('u = t++;')
})

test('a temporary a compound assignment reads after its use is kept', () => {
  const { code } = decoded(`function f(p) {
  var t, u;
  t = p;
  u = [t];
  t += 1;
  return [u, t, t];
}
RESULT = f(3);`)
  expect(code).toContain('t = p;')
})

// The value `t = p` writes is read past the list where control leaves before `t = 2`.
test.each([
  ['a break', 'z: { t = p; u = [t]; if (p) break z; t = 2; }'],
  ['a throw', 'try { t = p; u = [t]; t = p.k.k; } catch (e) {}'],
  [
    'a throw into a finally',
    'try { u(); } catch (e) { t = p; u = [t]; t = p.k.k; } finally { return [u, t, t]; }',
  ],
])('a temporary is kept where %s passes its next write', (_, body) => {
  const { code } = decoded(`function f(p) {
  var t, u;
  ${body}
  return [u, t, t];
}
RESULT = f(3);`)
  expect(code).toContain('t = p;')
})

test('a temporary folds past the units between it and its use where its value commutes with them', () => {
  // `g` is a name other functions reach; the literal runs nothing and touches no name, so it
  // moves past the statement, and the item, writing `g`.
  const { code } = decoded(`var g = 0, h = 0;
function f(a) {
  var t, y;
  t = 1;
  g = 2;
  y = a[t];
  return [y, g];
}
function k(a) {
  var u, z;
  u = 0, h = 3, z = a[u];
  return [z, h];
}
RESULT = [f([5, 6]), k([7])];`)
  expect(code).toContain('g = 2;')
  expect(code).toContain('return [a[1], g];')
  expect(code).toContain('h = 3;')
  expect(code).toContain('return [a[0], h];')
})

test('a value that runs code is kept past a unit between that runs code', () => {
  const { code } = decoded(`function f(o, h) {
  var t, y;
  t = o.k;
  h();
  y = [t];
  return y;
}
RESULT = f({ k: 5 }, function () {});`)
  expect(code).toContain('t = o.k;')
})

test('a compound statement between a temporary and its use keeps the write', () => {
  // A boundary (no control reaches it): only expression statements are moved past.
  const { code } = decoded(`function f(a, c) {
  var t, y;
  t = 1;
  if (c) {
    return 0;
  }
  y = a[t];
  return y;
}
RESULT = [f([5, 6], false), f([5, 6], true)];`)
  expect(code).toContain('t = 1;')
})

test('a temporary folds into a declaration of a name other functions read', () => {
  const { code, census } = decoded(`function f(o) {
  var t;
  t = o.k;
  var w = t;
  function g() {
    return w;
  }
  return [g(), w];
}
RESULT = f({ k: 5 });`)
  expect(census).toEqual({ folded: 1, joined: 0, copies: 0 })
  expect(code).toContain('var w = o.k;')
})

test("a parameter's copy read several times is read as the parameter", () => {
  const { code, census } = decoded(`function f(p, q) {
  var a;
  a = p;
  return [a + q, a * q, a];
}
RESULT = f(3, 4);`)
  expect(census.copies).toBe(1)
  expect(code).toContain('return [p + q, p * q, p];')
  expect(code).not.toMatch(/\ba\b/)
})

test('a copy of a var written once before it in an enclosing list is read as the var', () => {
  const { code, census } = decoded(`function f(p, c) {
  var s, a;
  s = p + 1;
  if (c) {
    a = s;
    return [a + c, a * c];
  }
  return [s, c];
}
RESULT = [f(3, 4), f(3, 0)];`)
  expect(census.copies).toBe(1)
  expect(code).toContain('return [s + c, s * c];')
  expect(code).not.toMatch(/\ba\b/)
})

test('a copy whose source is written again is kept', () => {
  const { code, census } = decoded(`function f(p, c) {
  var b, a;
  b = p + 1;
  a = b;
  if (c) b = 9;
  return [a, a + 1, b];
}
RESULT = [f(3, 1), f(3, 0)];`)
  expect(census.copies).toBe(0)
  expect(code).toContain('a = b;')
})

test('a copy read before it runs is kept', () => {
  const { code, census } = decoded(`function f(p) {
  var a, i, out = [];
  for (i = 0; i < 2; i++) {
    out.push(a);
    a = p;
    out.push(a, a);
  }
  return out;
}
RESULT = f(3);`)
  expect(census.copies).toBe(0)
  expect(code).toContain('a = p;')
})

test('a copy in a function mentioning arguments is kept', () => {
  const { code, census } = decoded(`function f(p) {
  var a;
  a = p;
  arguments[0] = 9;
  return [a, a + 1, p];
}
RESULT = f(3);`)
  expect(census.copies).toBe(0)
  expect(code).toContain('a = p;')
})

test('a copy a nested function reads is kept', () => {
  const { code, census } = decoded(`function f(p) {
  var a;
  a = p;
  var g = function () { return a; };
  return [g(), a, a];
}
RESULT = f(3);`)
  expect(census.copies).toBe(0)
  expect(code).toContain('return a;')
})

test('a copy waits for the read-once folds: a value on its way reaches the copy first', () => {
  const { code, census } = decoded(`function f(p) {
  var t, y, a;
  t = p + 1;
  y = t;
  a = y;
  return [a * 2, a * 3];
}
RESULT = f(3);`)
  expect(census.copies).toBe(0)
  expect(code).toContain('a = p + 1;')
})

// The host run alone on `source`, each `let` declarator named in `marks` marked as the slot
// program marks the backend's (`fymoduleRegister` on each, `fymoduleSlot` too on a `'slot'`'s):
// `{ code, census }`, run against the source.
const hostFolded = (source, marks) => {
  const ast = parse(source, { sourceType: 'script' })
  t.traverseFast(ast, (node) => {
    if (!t.isVariableDeclarator(node) || !Object.hasOwn(marks, node.id.name))
      return
    const register = { frame: 0, register: 0, web: 1 }
    node.id.extra = { fymoduleRegister: register }
    if (marks[node.id.name] === 'slot') node.id.extra.fymoduleSlot = register
  })
  const census = foldHostTemporaries(ast)
  const code = generate(ast).code
  expect(run(code)).toEqual(run(source))
  return { code, census }
}

test("the backend's lets, a slot's and a temporary's, fold as a var does; another let is kept", () => {
  const { code } = hostFolded(
    `function f(o) {
  let s, r, q;
  var y, z;
  s = o.k + 1;
  y = [s];
  r = o.k * 2;
  z = [r];
  q = o.k * 3;
  return [y, z, q];
}
RESULT = f({ k: 5 });`,
    { s: 'slot', r: 'temporary' },
  )
  expect(code).toContain('y = [o.k + 1];')
  expect(code).toContain('z = [o.k * 2];')
  expect(code).toContain('q = o.k * 3;')
})

test("a copy of a backend temporary's let written once before it is read as the let", () => {
  const { code } = hostFolded(
    `function f(o) {
  let s;
  var a;
  s = o.k;
  a = s;
  return [a, a, s];
}
RESULT = f({ k: 5 });`,
    { s: 'temporary' },
  )
  expect(code).toContain('return [s, s, s];')
})

test("the backend's operand copies fold into their call past a parameter read", () => {
  // The slot program's shape: each operand of a call copied into a temporary in the VM's order,
  // one a captured variable of the outer function, one the function's own parameter.
  const { code } = hostFolded(
    `var g = function (a, b) {
  return [a, b];
};
function outer(p) {
  var h = function (x) {
    let t1, t2, t3;
    t1 = g;
    t2 = h;
    t3 = x;
    return t1(t2 === h, t3);
  };
  return h(p);
}
RESULT = outer(4);`,
    { t1: 'temporary', t2: 'temporary', t3: 'temporary' },
  )
  expect(code).toContain('return g(h === h, x);')
})
