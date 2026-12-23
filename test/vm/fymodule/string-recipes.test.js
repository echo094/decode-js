// The string recipes' joiner calls folded: an outer function writing a recipe array's entries
// (fragments and indices of other entries) and joining them through joiner functions, decoded with
// `decodeFymodule` and run against its original.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT))
}

const decoded = (source) => {
  const { code, census } = decodeFymodule(source)
  expect(run(code)).toEqual(run(source))
  return { code, census: census.recipes }
}

// An outer function: the joiners `qr` (an entry's index) and `Gi` (an entry), `before` run before
// the entries are written, the entries 0 to 3 ("al", "alpha", "beta", "betaalpha!"), then `after`.
const outer = ({ before = '', after = '' }) => `(function () {
  var Yl = Function.prototype.call, n = Yl.bind(Yl);
  var K = "slice", y = "length", P = "push";
  var R, t0, t1;
  function qr(i) {
    var e, o, k, x;
    e = R[i];
    o = "";
    k = 0;
    while (k < e[y]) {
      x = e[k];
      o = o + (x[K] ? x : n(qr, null, x));
      k++;
    }
    return o;
  }
  function Gi(a) {
    var o, k, x;
    o = "";
    k = 0;
    while (k < a[y]) {
      x = a[k];
      o = o + (x[K] ? x : n(qr, null, x));
      k++;
    }
    return o;
  }
  ${before}
  R = [];
  R[0] = ["al"];
  t0 = [];
  t0[P](0, "pha");
  R[1] = t0;
  R[2] = ["be", "ta"];
  t1 = [];
  t1[P](2, 1, "!");
  R[3] = t1;
  ${after}
})();`

// `typeof use` keeps `use` mentioned once its calls are folded. In `writes`, an argument writing a
// name by `o = …` keeps the write before the string, `o` still read; one writing it inside a
// sequence, `(k = 1, 0)`, keeps its call.
test('a joiner call reading the outer function’s entries through temporaries is its string', () => {
  const { code, census } = decoded(
    outer({
      after: `function use() {
    var v, a, s;
    v = R[3];
    a = R[v[0]];
    s = n(Gi, null, a) + n(qr, null, 1);
    return s;
  }
  function writes(f) {
    var o, k, s;
    s = n(qr, null, (o = R[1])[0]) + o.length + n(qr, null, (k = 1, 0)) + k + f.length;
    return s;
  }
  RESULT = [use(), n(qr, null, 3), typeof use, writes([])];`,
    }),
  )
  expect(census.calls).toEqual({ folded: 3, kept: 1 })
  expect(census.temporaries.removed).toBe(2)
  expect(code).toContain('return "betaalpha";')
  expect(code).toContain(
    'RESULT = ["betaalpha", "betaalpha!", typeof use, writes([])];',
  )
  expect(code).toContain('(o = R[1], "al") + o.length + qr((k = 1, 0)) + k')
  expect(code).not.toContain('R[v[0]]')
})

// A temporary whose write's value goes nowhere, an item but the last of a sequence below a
// statement (on a logical's right side, in a conditional's arm, in a `return`), goes as one of a
// statement's sequence does; the sequence keeps its last item.
test('a temporary in a sequence below a statement goes', () => {
  const { code, census } = decoded(
    outer({
      after: `function logical(c) {
    var v, a, s;
    s = "";
    c && (v = R[3], a = R[v[0]], s = n(Gi, null, a));
    return s;
  }
  function arm(c) {
    var v, a, s;
    c ? (v = R[3], a = R[v[0]], s = n(Gi, null, a)) : (s = "");
    return s;
  }
  function ret(f) {
    var v, a;
    return v = R[3], a = R[v[0]], n(Gi, null, a) + f;
  }
  RESULT = [logical(1), logical(0), arm(1), arm(0), ret(""), typeof logical, typeof arm, typeof ret];`,
    }),
  )
  expect(census.temporaries.removed).toBe(6)
  expect(code).toContain('c && (s = "beta");')
  expect(code).toContain('c ? s = "beta" : s = "";')
  expect(code).toContain('return "beta" + f;')
  expect(code).not.toMatch(/v = R\[3\]|R\[v\[0\]\]/)
})

// A function expression's body runs only once the expression has run: the entries its function
// writes always before the expression are written before any read in it, at any depth. One made
// before the write proves nothing, nor a declaration placed after it: it is made, and here called,
// before the write runs.
test('an entry written before the function expression holding the read is read', () => {
  const { code } = decoded(
    outer({
      after: `function use() {
    var t, early, late, first;
    early = function () { return n(qr, null, 9); };
    try { first = hoisted(); } catch (e) { first = "unwritten"; }
    t = [];
    t[P]("in", "ner");
    R[9] = t;
    late = function () { return function () { return n(qr, null, 9); }; };
    function hoisted() { return n(qr, null, 9); }
    return [early(), late()(), first];
  }
  RESULT = use();`,
    }),
  )
  expect(code).toContain('return "inner";')
  expect(code.match(/return qr\(9\);/g)).toHaveLength(2)
})

test('an entry written only in another function keeps its calls', () => {
  const { code } = decoded(
    outer({
      after: `function w() { var t; t = []; t[P]("ot", "her"); R[8] = t; return 0; }
  function r() { var s; s = n(qr, null, 8) + n(qr, null, 0); return s; }
  w();
  RESULT = [r()];`,
    }),
  )
  expect(code).toContain('return qr(8) + "al";')
})

test('an argument through a name written twice is kept', () => {
  // `typeof use` keeps `use` mentioned once its calls are folded.
  const { code } = decoded(
    outer({
      after: `function use(f) {
    var x, s;
    x = 1;
    if (f) x = 2;
    s = n(qr, null, x) + n(qr, null, 0);
    return s;
  }
  RESULT = [use(0), use(1), typeof use];`,
    }),
  )
  expect(code).toContain('return qr(x) + "al";')
})

test('an entry whose array is changed after its write keeps the calls reading it', () => {
  // Entry 2 is pushed onto through `e`; entry 3 reads entry 2.
  const { code } = decoded(
    outer({
      after: `function m() { var e; e = R[2]; e[P]("!"); return e[y]; }
  function use() { var s; s = n(qr, null, 2) + n(qr, null, 0); return s; }
  RESULT = [m(), use(), n(qr, null, 3)];`,
    }),
  )
  expect(code).toContain('return qr(2) + "al";')
  expect(code).toContain('qr(3)]')
})

test('a joiner of another shape is recognized by what its body returns', () => {
  // `J` joins from the end and tells an index by `x === +x`, not by `slice`.
  const { code, census } = decoded(
    outer({
      after: `function J(i) {
    var e, o, k, x;
    e = R[i];
    o = "";
    k = e[y];
    while (k > 0) {
      k--;
      x = e[k];
      o = (x === +x ? n(J, null, x) : x) + o;
    }
    return o;
  }
  RESULT = [n(J, null, 3), J(1)];`,
    }),
  )
  expect(census.calls).toEqual({ folded: 2, kept: 0 })
  expect(code).toContain('RESULT = ["betaalpha!", "alpha"];')
})

test('a joiner call that can run before the entries are written keeps the array’s calls', () => {
  const { code, census } = decoded(
    outer({
      before: `function early() { var s; try { s = n(qr, null, 0); } catch (error) { s = "early"; } return s; }
  var first = early();`,
      after: `function use() { var s; s = n(qr, null, 1); return s; }
  RESULT = [first, use()];`,
    }),
  )
  expect(census.arrays).toEqual({ read: 0, refused: 1 })
  expect(code).toContain('return qr(1);')
})

// A read whose chain writes a name, `(w = R[2])[0]`, folds keeping the write, which goes once
// nothing reads `w`; `K[0]` reads no entry and stays. A temporary whose value writes a name,
// `r = (u = R[3])[0]`, becomes that write once nothing reads `r`, and it goes once nothing reads
// `u`.
test('an entry element read giving a string is the string', () => {
  const { code, census } = decoded(
    outer({
      after: `function use(f) {
    var v, w, s;
    v = R[3];
    s = v[2] + (w = R[2])[0] + w[1] + K[0] + f;
    return s;
  }
  function index(f) {
    var u, r, t;
    r = (u = R[3])[0], t = n(qr, null, r), f = t + u[2] + f;
    return f;
  }
  RESULT = [use([]), R[1][1], index([]), typeof index];`,
    }),
  )
  expect(census.reads.folded).toBe(5)
  expect(code).toContain('return "!beta" + K[0] + f;')
  expect(code).toContain('return "beta!" + f;')
  expect(code).toContain('RESULT = [use([]), "pha", index([]), typeof index];')
  expect(code).not.toMatch(/\b[vwur] = R\[|R\[[23]\]\[0\]/)
})

test('an entry item through a name written once before the entry is read', () => {
  const { code } = decoded(
    outer({
      after: `function use(f) {
    var u, t, s;
    u = "tem";
    t = [];
    t[P](u, "p", u);
    R[7] = t;
    s = n(qr, null, 7) + f;
    return s;
  }
  RESULT = [use("")];`,
    }),
  )
  expect(code).toContain('return "temptem" + f;')
})
