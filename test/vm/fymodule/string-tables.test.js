// The string tables decoded and their reads folded: an outer function decoding a shifted-character
// literal into a table by a loop and reading it through getters, decoded with `decodeFymodule` and
// run against its original.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { decodeStringTables } from '../../../src/vm/fymodule/string-tables.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.strings }
}

// The shifted-character form: the key's character, then per entry its length's and each
// character shifted by the key, every code offset by 32.
const encode = (entries, key = 5) =>
  String.fromCharCode(key + 32) +
  entries
    .map(
      (entry) =>
        String.fromCharCode(entry.length + 32) +
        [...entry]
          .map((c) => String.fromCharCode(c.charCodeAt(0) + key))
          .join(''),
    )
    .join('')

// An outer function: a getter `G`, `before` run before the table's decode, the constants the
// decode reads and the decode into `T`, then `after`.
const outer = ({ before = '', after = '' }) => `(function () {
  var h = String;
  var Yl = Function.prototype.call, n = Yl.bind(Yl);
  function G(i, u) {
    var r;
    r = void 0;
    r = T[i];
    return r;
  }
  var s, o, k, c, w, e, j, x;
  ${before}
  var d = "charCodeAt", p = "fromCharCode", y = "length";
  s = ${JSON.stringify(encode(['alpha', 'beta', 'gamma']))};
  o = [];
  k = s[d](0) - 32;
  j = 1;
  while (j < s[y]) {
    c = s[d](j++) - 32;
    w = [];
    e = 0;
    while (e < c) {
      x = s[d](j++) - k;
      w.push(h[p](x));
      e++;
    }
    o.push(w.join(""));
  }
  var T = o;
  ${after}
})();`

test('a table is written as its array and its reads as the strings they read', () => {
  // `d` is read after the decode too: a constant other code uses stays outside it, and its key is
  // then the name it holds (`foldStringNames`). `T.length` keeps the table read once its reads
  // are folded.
  const { code, census } = decoded(
    outer({
      after: 'RESULT = [n(G, null, 0), G(1), T[2], "a"[d](0), T.length];',
    }),
  )
  expect(census).toEqual({
    tables: { decoded: 1, refused: 0 },
    getters: { folded: 2, kept: 0 },
    reads: { folded: 1, kept: 0 },
  })
  expect(code).toContain('["alpha", "beta", "gamma"]')
  expect(code).toContain(
    'RESULT = ["alpha", "beta", "gamma", "a".charCodeAt(0), T.length];',
  )
  expect(code).not.toMatch(/\bwhile\b/)
})

test('a table written by an expression statement of its own is decoded', () => {
  // `T = o;` alone: the statement's one expression is its unit, as a sequence's items are.
  const { code, census } = decoded(
    outer({ after: 'RESULT = [G(0), T[2]];' }).replace(
      'var T = o;',
      'var T;\n  T = o;',
    ),
  )
  expect(census).toEqual({
    tables: { decoded: 1, refused: 0 },
    getters: { folded: 1, kept: 0 },
    reads: { folded: 1, kept: 0 },
  })
  expect(code).toContain('RESULT = ["alpha", "gamma"];')
  expect(code).not.toMatch(/\bwhile\b/)
})

test('a read through an index temporary in an arm folds', () => {
  // The host fold writes `q` into the read before the tables' fold reads its index.
  const { code, census } = decoded(
    outer({
      after:
        'var q, z; RESULT = [G(0)]; RESULT && (q = 2, z = T[q], RESULT.push(z));',
    }),
  )
  expect(census.reads).toEqual({ folded: 1, kept: 0 })
  expect(code).toContain('RESULT && RESULT.push("gamma");')
})

test('a getter call with an index no literal gives is kept', () => {
  const { code, census } = decoded(
    outer({ after: 'var i = 2; RESULT = [G(0), G(i)];' }),
  )
  expect(census.getters).toEqual({ folded: 1, kept: 1 })
  expect(code).toContain('G(i)')
})

test('a table written again keeps its reads', () => {
  const { code, census } = decoded(
    outer({ after: 'T[0] = "changed"; RESULT = [G(0), T[1]];' }),
  )
  expect(census.tables.decoded).toBe(1)
  expect(census.getters.folded + census.reads.folded).toBe(0)
  expect(code).toContain('G(0)')
})

test('a table read by a statement the run evaluates after its write is decoded', () => {
  // `RESULT = [T[2]]` runs in the run: the loop that filled the array is a writer of its read.
  const { code, census } = decoded(outer({ after: 'RESULT = [T[2]];' }))
  expect(census.tables).toEqual({ decoded: 1, refused: 0 })
  expect(code).toContain('RESULT = ["gamma"];')
  expect(code).not.toMatch(/\bwhile\b/)
})

test('a table read before its write of the decode value stays', () => {
  // The table is `T = (T, o)`, a sequence item; `RESULT = [T[0]]` ran before it, reading the
  // first write.
  const { code, census } = decoded(
    outer({ after: 'RESULT = [T[0]]; T = (T, o), 0; RESULT.push(G(1));' }),
  )
  expect(census.tables).toEqual({ decoded: 0, refused: 1 })
  expect(code).toMatch(/\bwhile\b/)
})

test('the stage alone keeps a table whose array a decode unit after its write fills', () => {
  // Without the webs split before it, the late `x = "z"` shares the loop's `x`, read only in the
  // decode: an unread write the decode takes, run after the table's write.
  const source = outer({ after: 'o.push(x = "z"); RESULT = [T[3], G(0)];' })
  const ast = parse(source)
  expect(decodeStringTables(ast).tables).toEqual({ decoded: 0, refused: 1 })
  const { code } = generate(ast)
  expect(run(code)).toEqual(run(source))
  expect(code).toMatch(/\bwhile\b/)
})

test('a decode whose names code after it reads stays', () => {
  const { code, census } = decoded(outer({ after: 'RESULT = [G(0), k, j];' }))
  expect(census.tables).toEqual({ decoded: 0, refused: 1 })
  expect(code).toMatch(/\bwhile\b/)
})

test('a decode whose value a statement evaluated after it reads stays', () => {
  const { code, census } = decoded(
    outer({ after: 'var z = j + 1; j = 0; k = 0; RESULT = [G(0), z];' }),
  )
  expect(census.tables).toEqual({ decoded: 0, refused: 1 })
  expect(code).toMatch(/\bwhile\b/)
})

test('a getter that can run before the table is written keeps its calls', () => {
  const { code, census } = decoded(
    outer({
      before:
        'function early() { try { return G(0); } catch (error) { return "early"; } } var first = early();',
      after: 'RESULT = [first, G(1)];',
    }),
  )
  expect(census.tables.decoded).toBe(1)
  expect(census.getters.folded).toBe(0)
  expect(code).toContain('G(1)')
})

test('a getter bound before the table into a slot no code reads still folds', () => {
  // The slot program drops the unread store and keeps its value, the bind, as a statement.
  const { code, census } = decoded(`!function () {
  var k = null;
  if ("undefined" != typeof globalThis) k = globalThis;else if ("undefined" != typeof global) k = global;else if ("undefined" != typeof self) k = self;else {
    if ("undefined" == typeof window) throw new Error("Unable to detect global object.");
    k = window;
  }
  var l = [];
  var h = String;
  var Yl = Function.prototype.call, n = Yl.bind(Yl);
  function G(i) {
    var r;
    r = void 0;
    r = T[i];
    return r;
  }
  l[2] = k["Function"]["prototype"]["call"];
  l[3] = l[2]["bind"](l[2]);
  l[4] = k["Function"]["prototype"]["bind"];
  l[5] = n(l[3], null, l[4], G, null);
  l[6] = n(l[3], null, l[4], G, null);
  l[7] = n(l[3], null, l[4], G, null);
  var s, o, kk, c, w, e, j, x;
  var d = "charCodeAt", p = "fromCharCode", y = "length";
  s = ${JSON.stringify(encode(['alpha', 'beta']))};
  o = [];
  kk = s[d](0) - 32;
  j = 1;
  while (j < s[y]) {
    c = s[d](j++) - 32;
    w = [];
    e = 0;
    while (e < c) {
      x = s[d](j++) - kk;
      w.push(h[p](x));
      e++;
    }
    o.push(w.join(""));
  }
  var T = o;
  RESULT = [n(G, null, 0), (0, l[5])(1), (0, l[6])(0)];
}();`)
  expect(census.tables.decoded).toBe(1)
  expect(census.getters).toEqual({ folded: 1, kept: 0 })
  expect(code.split('Function_prototype_bind, G, null)').length - 1).toBe(2)
})

test("a decode writing the backend's lets, slots or temporaries, is a table's decode, as with a var", () => {
  // The slot program's backend declares its variables as `let`s at the function body's top, each
  // marked with its register, a slot's also as a slot; here the decode's names are such variables,
  // `s` to `e` slots and `j`, `x` temporaries.
  const source = outer({ after: 'RESULT = [n(G, null, 0), G(1), T[2]];' })
    .replace('  var s, o, k, c, w, e, j, x;\n', '')
    .replace(
      '(function () {\n',
      '(function () {\n  let s, o, k, c, w, e, j, x;\n',
    )
  const ast = parse(source)
  t.traverseFast(ast, (node) => {
    if (t.isVariableDeclaration(node, { kind: 'let' }))
      for (const { id } of node.declarations) {
        const mark = { frame: 0, register: 0, web: 1 }
        id.extra = ['j', 'x'].includes(id.name)
          ? { fymoduleRegister: mark }
          : { fymoduleRegister: mark, fymoduleSlot: mark }
      }
  })
  const census = decodeStringTables(ast)
  const { code } = generate(ast)
  expect(census.tables).toEqual({ decoded: 1, refused: 0 })
  expect(code).not.toMatch(/\bwhile\b/)
  expect(run(code)).toEqual(run(source))
})

test("a getter declaring the backend's lets evaluates them as vars; another let refuses", () => {
  // A getter the slot program lowered opens with its frame's `let`s, each marked with its
  // register; a `let` the backend did not write is a lexical declaration the evaluator refuses.
  const getters = (marked) => {
    const source = outer({ after: 'RESULT = [G(1), G(0)];' }).replace(
      '    var r;\n',
      '    let r;\n',
    )
    const ast = parse(source)
    t.traverseFast(ast, (node) => {
      if (marked && t.isVariableDeclarator(node) && node.id.name === 'r')
        node.id.extra = { fymoduleRegister: { frame: 1, register: 9, web: 1 } }
    })
    const census = decodeStringTables(ast)
    const { code } = generate(ast)
    expect(run(code)).toEqual(run(source))
    return { census, code }
  }
  const { census, code } = getters(true)
  expect(census.getters).toEqual({ folded: 2, kept: 0 })
  expect(code).toContain('RESULT = ["beta", "alpha"];')
  expect(getters(false).census.getters).toEqual({ folded: 0, kept: 0 })
})
