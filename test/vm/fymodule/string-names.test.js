// The strings read through a name: an outer function's names written once a string (and a copy of
// one), read as member keys and in other reads by its functions, and a function's own names written
// in a block, each decoded with `decodeFymodule` and run against the original. A member key is
// always the property; another read is the string when it is a built-in name or the name is read
// once. A read whose name may be read before its write keeps the name.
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
  return { code, census: census.names }
}

// An outer function: `before` runs before its names are written, `after` after them.
const outer = ({ before = '', after = '' }) => `(function () {
  var l, P;
  function take(list) {
    var out = list[K]();
    out[P](list[N]);
    return out[J](d);
  }
  ${before}
  var K = "slice", N = "length", J = "join", d = "a-b";
  l = "push";
  P = l;
  ${after}
  RESULT = [take([1, 2, 3]), { "a-b": 4 }[d]];
})();`

test("an outer function's names read as keys by its functions are the names, the writes gone", () => {
  const { code, census } = decoded(outer({}))
  expect(code).toMatch(/list\.slice\(\)/)
  expect(code).toMatch(/out\.push\(list\.length\)/)
  expect(code).toMatch(/out\.join\(d\)/)
  expect(code).toMatch(/\{\s*"a-b": 4\s*\}\["a-b"\]/)
  expect(code).not.toMatch(/"slice"|"length"|"join"/)
  // `P` copies `l`, which holds "push" when the copy runs; both writes go once nothing reads them.
  expect(code).not.toMatch(/P = l|l = "push"/)
  // `d` is read in two places, a key and an argument: the key is the property, the argument keeps
  // the name, though once the key is folded it is the name's one read left.
  expect(census).toEqual({ names: 5, folded: 5, kept: 0, reads: 0 })
})

test('a key whose name a function called before the write reads keeps the name', () => {
  const { code, census } = decoded(
    outer({
      before:
        'var early = (function () { try { return take([1]); } catch (e) { return "early"; } })();',
    }),
  )
  expect(code).toMatch(/list\[K\]\(\)/)
  expect(code).toMatch(/out\[P\]\(list\[N\]\)/)
  expect(census.kept).toBeGreaterThan(0)
})

test("a function's own name written in a block is the name in that block's later statements", () => {
  const { code, census } = decoded(`(function () {
  function pick(list, flag) {
    var K, N, out = [];
    if (flag) {
      out.push(typeof K);
      K = "slice";
      N = "length";
      out.push(list[K](1)[N], list[K](2)[N]);
      function hoisted() { return list[N]; }
      out.push(hoisted());
    }
    return out;
  }
  RESULT = [pick([1, 2, 3], true), pick([1], false)];
})();`)
  expect(code).toMatch(/list\.slice\(1\)\.length, list\.slice\(2\)\.length/)
  // A declared function is made where its block starts, before the write: it keeps the name.
  expect(code).toMatch(/return list\[N\]/)
  expect(census).toEqual({ names: 2, folded: 4, kept: 1, reads: 0 })
})

test('a name written twice keeps its keys', () => {
  const { code, census } = decoded(`(function () {
  var K = "slice";
  function cut(list) { return list[K](1); }
  RESULT = [cut([1, 2])];
  K = "concat";
  RESULT.push(cut([3]));
})();`)
  expect(code).toMatch(/list\[K\]\(1\)/)
  expect(census).toEqual({ names: 0, folded: 0, kept: 0, reads: 0 })
})

test("a name written by an item of a sequence is the name in the sequence's later items", () => {
  const { code, census } = decoded(`(function () {
  function size(list) {
    var N, M, out;
    out = [typeof N], N = "length", out.push(list[N], list[N] + 1);
    var M = "slice", copy = list[M](1), again = list[M](2);
    return [out, copy, again];
  }
  RESULT = [size([1, 2, 3])];
})();`)
  expect(code).toMatch(/out\.push\(list\.length, list\.length \+ 1\)/)
  expect(code).toMatch(/list\.slice\(1\)/)
  expect(census).toEqual({ names: 2, folded: 4, kept: 0, reads: 0 })
})

test("a name written in a conditional's arm is the name in the arm's later items only", () => {
  // The write stands in an arm of `?:`, so no statement always runs it; the arm's later items run
  // after it. `P`, a built-in name, is read again after the conditional, where the arm may not
  // have run: that read keeps the name.
  const { code, census } = decoded(`(function () {
  function probe(o, skip) {
    var P, out;
    out = skip ? [255] : (P = "platform", [P in o, typeof o[P]]);
    return [out, P];
  }
  RESULT = [probe({ platform: 1 }, false), probe({}, true)];
})();`)
  expect(code).toMatch(
    /\(P = "platform", \["platform" in o, typeof o\.platform\]\), P\]/,
  )
  expect(census).toEqual({ names: 1, folded: 1, kept: 0, reads: 1 })
})

test('a key the unread writes leave reading the name is the name', () => {
  // `t` is read by nothing: the unread stage reduces `o[t = K]` to `o[K]`, which the fold in the
  // rounds after it reads. `K` is read elsewhere too, so no temporary fold takes it, and its
  // string is the program's own, read in several places: those reads keep the name.
  const { code } = decoded(`(function () {
  function cut(o) {
    var K, t;
    K = "cut_";
    return [o[t = K](1), K, K];
  }
  RESULT = [cut({ cut_: function (n) { return n + 1; } })];
})();`)
  expect(code).toMatch(/return \[o\.cut_\(1\), K, K\]/)
})

// A name read in other places than a member key: `typeof x === F`, an argument, an operand.
const reads = ({ before = '', value }) => `(function () {
  var F;
  function kind(x) {
    return [typeof x === F ? 1 : 0, typeof x !== F, [F].length];
  }
  ${before}
  F = ${JSON.stringify(value)};
  RESULT = [kind(kind), kind(1)];
})();`

test('a built-in name read in several places is the string in each', () => {
  const { code, census } = decoded(reads({ value: 'function' }))
  expect(code).toMatch(
    /typeof x === "function" \? 1 : 0, typeof x !== "function", \["function"\]/,
  )
  expect(code).not.toMatch(/\bF\b/)
  expect(census).toEqual({ names: 1, folded: 0, kept: 0, reads: 3 })
})

test("a string of the program's own read in several places keeps its name", () => {
  const { code, census } = decoded(reads({ value: 'fy_kind' }))
  expect(code).toMatch(/typeof x === F \? 1 : 0, typeof x !== F, \[F\]/)
  expect(census).toEqual({ names: 0, folded: 0, kept: 0, reads: 0 })
})

test('a read a function called before the write makes keeps the name', () => {
  const { code, census } = decoded(
    reads({ value: 'function', before: 'var early = kind(1);' }),
  )
  expect(code).toMatch(/typeof x === F/)
  expect(census.reads).toBe(0)
})

// A string is no function: called, it throws another message than the name's value would.
test('a built-in name read as a callee keeps the name', () => {
  const { code, census } = decoded(`(function () {
  var F;
  function probe() {
    try { F(); } catch (e) { return e instanceof TypeError; }
  }
  F = "function";
  RESULT = [probe()];
})();`)
  expect(code).toMatch(/F\(\)/)
  expect(census.reads).toBe(0)
})

// `D` is read by nothing: the unread stage removes `D = F`, and the string's one read left is the
// place the program reads it.
test("a copy nothing reads is no place a string of the program's own is read", () => {
  const { code } = decoded(`(function () {
  var F;
  function tag(x) { var D; D = F; return [x, F]; }
  F = "fy_kind";
  RESULT = [tag(1)];
})();`)
  expect(code).toMatch(/return \[x, "fy_kind"\]/)
  expect(code).not.toMatch(/\bF\b/)
})
