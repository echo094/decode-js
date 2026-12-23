// The strings decoded in place: an outer function's constants (`charCodeAt`, `length`,
// `fromCharCode`, `String`) and functions that decode a literal by a loop over its characters, in
// the fymodule program's three key forms, or build one from split literals, decoded with
// `decodeFymodule` and run against the original.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { decodeInlineStrings } from '../../../src/vm/fymodule/inline-strings.js'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.inline }
}

const codes = (s) => [...s].map((c) => c.charCodeAt(0))
const literal = (numbers) => JSON.stringify(String.fromCharCode(...numbers))

// A fixed key: each code is the character's code `^ k`.
const fixed = (s, k) => literal(codes(s).map((c) => c ^ k))
// A chained key: the first code `^ k`, each next one `^` the code before it.
const chained = (s, k) => {
  const out = []
  for (const c of codes(s)) out.push(c ^ (out.length ? out[out.length - 1] : k))
  return literal(out)
}
// A shifted code: each code is the character's code `+ k`.
const shifted = (s, k) => literal(codes(s).map((c) => c + k))

// The three loops over the input `s` into `o`, in the program's forms.
const fixedLoop = (k) => `o = "";
    i = 0;
    while (i < s[y]) {
      c = ${k} ^ s[d](i);
      o = o + h[p](c);
      i++;
    }`
const chainedLoop = (k) => `o = "";
    e = 0;
    i = 0;
    while (i < s[y]) {
      i || (e = ${k});
      c = s[d](i);
      x = c ^ e;
      e = c;
      o = o + h[p](x);
      i++;
    }`
const shiftedLoop = (k) => `o = "";
    i = 0;
    while (i < s[y]) {
      c = s[d](i) - ${k};
      o = o + h[p](c);
      i++;
    }`

// An outer function: `before` runs before the constants are written, `after` after them.
const outer = ({ before = '', after = '' }) => `(function () {
  ${before}
  var d = "charCodeAt", y = "length", p = "fromCharCode";
  var h = String;
  ${after}
})();`

test('a loop over a literal is the string it decodes, in each key form', () => {
  const { code, census } = decoded(
    outer({
      after: `function one() {
    var s, o, i, c, unread;
    unread = 5;
    s = ${fixed('webdriver', 627)};
    ${fixedLoop(627)}
    return o;
  }
  function two() {
    var s, o, i, c, e, x;
    s = ${chained('plugins', 311)};
    ${chainedLoop(311)}
    return o;
  }
  function three() {
    var s, o, i, c;
    s = ${shifted('WindVane', 614)};
    ${shiftedLoop(614)}
    return o;
  }
  var s, o, i, c;
  if (h) {
    s = ${fixed('toString', 22)};
    ${fixedLoop(22)}
  }
  RESULT = [one(), two(), three(), o];`,
    }),
  )
  expect(census).toEqual({
    decoded: 4,
    refused: 0,
    lists: { decoded: 0, kept: 0 },
  })
  expect(code).not.toContain('while')
  // The chained key's start value, read only by the loop, goes with it.
  expect(code).not.toContain('e = 0')
  // Each result folds into its one use after the strings; the block's is read outside its list.
  for (const s of ['webdriver', 'plugins', 'WindVane'])
    expect(code).toContain(`return "${s}";`)
  expect(code).toContain('o = "toString";')
})

test("a loop in the outer function's own body is decoded once", () => {
  const { code, census } = decoded(
    outer({
      after: `var s, o, i, c;
  s = ${fixed('userAgent', 41)};
  ${fixedLoop(41)}
  RESULT = [o].join();`,
    }),
  )
  expect(census).toEqual({
    decoded: 1,
    refused: 0,
    lists: { decoded: 0, kept: 0 },
  })
  expect(code).toContain('RESULT = ["userAgent"].join();')
})

test('an input through a chain of concatenations is read', () => {
  const k = 859
  const { code } = decoded(
    outer({
      after: `function use() {
    var a, b, s, o, i, c;
    a = ${fixed('get', k)};
    b = a + ${fixed('Para', k)};
    s = b + ${fixed('meter', k)};
    ${fixedLoop(k)}
    return o;
  }
  RESULT = use();`,
    }),
  )
  expect(code).toContain('return "getParameter";')
  expect(code).not.toContain('b = a +')
})

test('a loop whose own temporary code after it reads stays', () => {
  const { code, census } = decoded(
    outer({
      after: `function use(f) {
    var s, o, i, c;
    s = ${fixed('webdriver', 53)};
    ${fixedLoop(53)}
    f();
    return [o, c];
  }
  RESULT = use(function () {});`,
    }),
  )
  expect(census.decoded).toBe(0)
  expect(code).toMatch(/for \(i = 0; i < s/)
})

test('a function that can run before the constants are written keeps its loop', () => {
  const { code, census } = decoded(
    outer({
      before: `function use() {
    var s, o, i, c;
    s = ${fixed('webdriver', 53)};
    ${fixedLoop(53)}
    return o;
  }
  var early = use();`,
      after: `RESULT = [early, use()];`,
    }),
  )
  expect(census.decoded).toBe(0)
  expect(code).toMatch(/for \(i = 0; i < s/)
})

test('an input an earlier write can reach keeps its loop', () => {
  const { code, census } = decoded(
    outer({
      after: `function use(f) {
    var s, o, i, c;
    s = ${fixed('webdriver', 53)};
    if (f) s = ${fixed('plugins', 53)};
    ${fixedLoop(53)}
    return o;
  }
  RESULT = [use(0), use(1)];`,
    }),
  )
  expect(census.decoded).toBe(0)
  expect(code).toMatch(/for \(i = 0; i < s/)
})

test('a string a chain of literals builds, with no loop, is left to the temporaries fold', () => {
  const source = outer({
    after: `function use() {
    var a, b;
    a = "web", b = a + "gl";
    return [b, b];
  }
  RESULT = use();`,
  })
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  expect(census.inline).toEqual({
    decoded: 0,
    refused: 0,
    lists: { decoded: 0, kept: 0 },
  })
  expect(code).toContain('b = "webgl";')
  expect(code).not.toContain('a = "web"')
})

test('a chain of literals the temporaries fold cannot take is no string the inline stage decodes', () => {
  // A compound statement between the literal's write and its use: the fold keeps it, and a run
  // that made no string from character codes decodes no encoding (a boundary: the fold's Known
  // Gaps). `a` is read twice, so the string-name fold keeps it too.
  const source = outer({
    after: `function use() {
    var a, n, b;
    a = "web";
    if (RESULT) n = 1;
    b = a + "gl";
    return [b, b, n, a];
  }
  RESULT = use();`,
  })
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  expect(census.inline).toEqual({
    decoded: 0,
    refused: 0,
    lists: { decoded: 0, kept: 0 },
  })
  expect(code).toContain('a = "web";')
})

test('the stage alone drops the declarators of the names its decode and result unit mentioned', () => {
  // Without the temporaries fold after it: the loop's temporaries, the input and the index, go
  // with their declarators; the result's name, read by the return, and a write nothing read before
  // (not the decode's) stay.
  const ast = parse(
    outer({
      after: `function one() {
    var s, o, i, c, unread;
    unread = 5;
    s = ${fixed('webdriver', 627)};
    ${fixedLoop(627)}
    return o;
  }
  RESULT = one();`,
    }),
  )
  expect(decodeInlineStrings(ast)).toEqual({
    decoded: 1,
    refused: 0,
    lists: { decoded: 0, kept: 0 },
  })
  const { code } = generate(ast)
  expect(code).toContain('var o, unread;')
  expect(code).toContain('unread = 5;')
  expect(code).toContain('o = "webdriver";')
})

// The fymodule canvas probe's form: a list the program splits from a literal, held by a name read
// only by literal index, each part copied into a name used as a key.
test('a split list read only by literal index is its parts, and its write goes', () => {
  const source = (use) => `!function () {
  function f(i) {
    var L, a, b, o;
    L = "createElement/div/id".split("/");
    ${use}
  }
  RESULT = [f(1)];
}();`
  const { code, census } = decoded(
    source('a = L[1]; b = L[2]; o = {}; o[b] = a; return [o.id, L[0]];'),
  )
  expect(code).not.toContain('split')
  expect(code).toContain('"div"')
  expect(code).toContain('"createElement"')
  expect(census.lists).toEqual({ decoded: 1, kept: 0 })
  // Controls: a read by a name, and a read inside a function the write does not run before.
  const byName = decoded(source('return [L[i], L[0]];'))
  expect(byName.code).toContain('.split("/")')
  expect(byName.census.lists).toEqual({ decoded: 0, kept: 1 })
  const nested = decoded(source('return [function () { return L[1]; }()];'))
  expect(nested.code).toContain('.split("/")')
  expect(nested.census.lists).toEqual({ decoded: 0, kept: 1 })
})

// The sample's form when this stage runs: the list's string and separator through names written
// just before the call, its key `split` an outer constant written after the function, before the
// call that runs it.
test('a split list through names and an outer constant key is its parts', () => {
  const source = (call) => `(function () {
  function f(i) {
    var A, B, L, a, b, o;
    A = "createElement/div/id";
    B = "/";
    L = A[S](B);
    a = L[1]; b = L[2]; o = {}; o[b] = a;
    return [o.id, L[0]];
  }
  ${call}
})();`
  const ok = parse(source('var S = "split";\n  RESULT = [f(1)];'))
  expect(decodeInlineStrings(ok).lists).toEqual({ decoded: 1, kept: 0 })
  const code = generate(ok).code
  expect(code).not.toMatch(/L = |\bL\[/)
  expect(code).toContain('a = "div";')
  expect(code).toContain('b = "id";')
  expect(code).toContain('return [o.id, "createElement"];')
  // Control: a call that can run before the constant is written knows no constant: the list stays.
  const early = parse(source('RESULT = [f(1)];\n  var S = "split";'))
  expect(decodeInlineStrings(early).lists).toEqual({ decoded: 0, kept: 0 })
  expect(generate(early).code).toContain('L = A[S](B);')
  // Through the whole decode, run against the original.
  const whole = decoded(source('var S = "split";\n  RESULT = [f(1)];'))
  expect(whole.code).not.toContain('split')
  expect(whole.census.lists).toEqual({ decoded: 1, kept: 0 })
})
