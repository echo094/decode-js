// Decided tests: hand-written flattened functions in the fymodule template (state = N << 1 | case),
// each decoded and run against its original. A state that only compares a variable with a number
// is decided on each edge whose value is known: the edge goes to the arm the test takes, and the
// test leaves the output once no edge runs it. The variable is the outer function's, as the flag an
// island program writes; its writes go with the unread writes.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const prelude = 'var Yl = Function.prototype.call, n = Yl.bind(Yl);'

// `pick(x)` in an outer function declaring `outer`: state 0 runs `enter` (which jumps to state 1),
// state 1 runs `test`, state 2 is the yes arm and state 3 the no arm. `local` declares more of
// `pick`'s variables.
const flattened = ({ outer = 'V', local = '', enter, test }) => `
var pick = (function () {
  var ${outer};
  function pick(x) {
    var out = []${local};
    for (var S = 0; void 0 !== S;) {
      var N = 1 & S >> 1;
      switch (1 & S) {
        case 0:
          n(function () {
            0 == N ? (${enter}) : (out.push("yes"), S = void 0);
          }, this);
          break;
        case 1:
          n(function () {
            0 == N ? (${test}) : (out.push("no"), S = void 0);
          }, this);
          break;
      }
    }
    return out;
  }
  return pick;
})();`

function decodeAndRun(source, calls) {
  const run = (code) => {
    const context = { RESULT: undefined }
    runInNewContext(`${code}\nRESULT = [${calls}];`, context, {
      timeout: scriptTimeout,
    })
    return context.RESULT
  }
  const { code, census } = decodeFymodule(`${prelude}\n${source}`)
  return {
    code,
    census,
    original: run(`${prelude}\n${source}`),
    decoded: run(code),
  }
}

const testsOf = (census) =>
  census.loops.lowered.reduce(
    (sum, { tests }) => ({
      decided: sum.decided + tests.decided,
      kept: sum.kept + tests.kept,
    }),
    { decided: 0, kept: 0 },
  )

test('a flag of the outer function written last decides the test, and its writes go', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      enter: 'out.push(x), V = 27, S = 1',
      test: 'S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/===|"no"/)
  expect(code).not.toMatch(/\bV\b/)
})

test('two edges with different values each go to their own arm, whichever comparison tests them', () => {
  for (const test of [
    'S = V !== 27 ? 3 : 2',
    'S = 27 == V ? 2 : 3',
    'S = V != 9 ? 2 : 3',
  ]) {
    const { code, census, original, decoded } = decodeAndRun(
      flattened({ enter: 'x ? (V = 27, S = 1) : (V = 9, S = 1)', test }),
      'pick(1), pick(0)',
    )
    expect(decoded).toEqual(original)
    expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
    expect(code).not.toMatch(/[!=]=/)
    expect(code).toMatch(/"yes"/)
    expect(code).toMatch(/"no"/)
  }
})

test('a write through a destructuring pattern ends the known value', () => {
  for (const write of ['[V] = [6]', '({ a: V } = { a: 6 })', '[V = 1] = [6]']) {
    const { census, original, decoded } = decodeAndRun(
      flattened({
        outer: 'U',
        local: ', V',
        enter: `V = 5, ${write}, S = 1`,
        test: 'S = 5 === V ? 2 : 3',
      }),
      'pick(1)',
    )
    expect(original).toEqual([['no']])
    expect(decoded).toEqual(original)
    expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
  }
})

test('a call after the write of an outer flag keeps the test', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      enter: 'V = 27, out.push(x), S = 1',
      test: 'S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
  expect(code).toMatch(/27 === V/)
})

test('a call after the write of the host own variable still decides the test', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      outer: 'unused',
      local: ', V',
      enter: 'V = 27, out.push(x), S = 1',
      test: 'S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/===/)
})

// The region writes the variable a number, so the test is read; its one edge carries no constant
// (a later write of `x`), so the test still runs.
test('a value the edge does not carry as a constant keeps the test', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      enter: 'V = 27, V = x, S = 1',
      test: 'S = 27 === V ? 2 : 3',
    }),
    'pick(27), pick(1), pick(0)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
  expect(code).toMatch(/27 === V/)
})

// The region model cuts a state at its transfers, so code before the test is a case of its own on
// the edge into the test: an outer flag is lost across it, the host's own variable is not.
test('code before the test in its state keeps an outer flag and decides the host own variable', () => {
  const outer = decodeAndRun(
    flattened({
      enter: 'V = 27, S = 1',
      test: 'out.push(x), S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(outer.decoded).toEqual(outer.original)
  expect(testsOf(outer.census)).toEqual({ decided: 0, kept: 1 })
  expect(outer.code).toMatch(/27 === V/)
  const own = decodeAndRun(
    flattened({
      outer: 'unused',
      local: ', V',
      enter: 'V = 27, S = 1',
      test: 'out.push(x), S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(own.decoded).toEqual(own.original)
  expect(testsOf(own.census)).toEqual({ decided: 1, kept: 0 })
  expect(own.code).not.toMatch(/===/)
})

test('a host variable a nested function writes keeps the test', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      outer: 'unused',
      local: ', V, set = function () { V = 9; }',
      enter: 'V = 27, set(), S = 1',
      test: 'S = 27 === V ? 2 : 3',
    }),
    'pick(1)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
  expect(code).toMatch(/27 === V/)
})

// A region holding a return: the return reads a register of its own, and the test is still decided.
test('a region whose arm returns is decided too', () => {
  const source = `
var pick = (function () {
  var V;
  function pick(x) {
    var out = [];
    for (var S = 0; void 0 !== S;) {
      var N = 1 & S >> 1;
      switch (1 & S) {
        case 0:
          if (0 == N) { out.push(x); V = 27; S = 1; } else { out.push("yes"); S = void 0; }
          break;
        case 1:
          if (0 == N) { S = 27 === V ? 2 : 3; } else { return ["no", x]; }
          break;
      }
    }
    return out;
  }
  return pick;
})();`
  const { code, census, original, decoded } = decodeAndRun(source, 'pick(1)')
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/===|"no"/)
})

// A `for (i = 0; i < list.length; i++)` loop whose first-pass flag is dispatched as a state:
// state 1 tests `F` alone, `S = F ? 3 : 4`, state 3 runs the update, state 4 sets `F = 1` and
// tests the loop. `enter` is the init state's flag write; `head` runs in state 1 ahead of the test.
const dispatchedFlag = (enter, head = '') => `
function double(list, x) {
  var i, F, a, b, o = {}, out = [];
  for (var S = 0; void 0 !== S;) {
    var N = 3 & S >> 1;
    switch (1 & S) {
      case 0:
        n(function () {
          0 == N
            ? (i = 0, ${enter}, S = 1)
            : 1 == N
              ? (out.push(list[i] * 2), S = 1)
              : (F = 1, S = i < list.length ? 2 : void 0);
        }, this);
        break;
      case 1:
        n(function () {
          0 == N ? (${head}S = F ? 3 : 4) : (i++, S = 4);
        }, this);
        break;
    }
  }
  return out;
}`

test('a first-pass flag tested alone is decided on each edge, and its writes go', () => {
  const { code, census, original, decoded } = decodeAndRun(
    dispatchedFlag('F = 0'),
    'double([1, 2, 3]), double([])',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/\bF\b/)
  expect(code).toMatch(/for \(i = 0; i < list\.length; i\+\+\)/)
})

// The sample's loop heads reset their body's variables ahead of the flag: entry and back edge meet
// at the resets, so the test is decided on the edges into them, each arm behind a copy of them.
test('a flag tested behind constant resets is decided on the edges into them', () => {
  const { code, census, original, decoded } = decodeAndRun(
    dispatchedFlag('F = 0', 'a = void 0, b = "", '),
    'double([1, 2, 3]), double([])',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.refusals).toEqual([])
  expect(testsOf(census)).toEqual({ decided: 1, kept: 0 })
  expect(code).not.toMatch(/\bF\b/)
  expect(code).toMatch(/for \(i = 0; i < list\.length; i\+\+\)/)
})

// A member write may run a setter and a call runs code: neither is a reset, and the test stays.
test('a head that runs code ahead of the flag keeps the test', () => {
  for (const head of ['o.k = void 0, ', 'out.push(0), ']) {
    const { code, census, original, decoded } = decodeAndRun(
      dispatchedFlag('F = 0', head),
      'double([1, 2, 3]), double([])',
    )
    expect(decoded).toEqual(original)
    expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
    expect(code).toMatch(/\bF\b/)
  }
})

test('a variable tested alone keeps its test where an edge carries no constant', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({
      enter: 'V = 1, V = x, S = 1',
      test: 'S = V ? 2 : 3',
    }),
    'pick(1), pick(0), pick("")',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 0, kept: 1 })
  expect(code).toMatch(/\bV\b/)
})

test('a name no case writes a number to is not read as a test', () => {
  const { code, census, original, decoded } = decodeAndRun(
    flattened({ enter: 'V = x, S = 1', test: 'S = V ? 2 : 3' }),
    'pick(1), pick(0)',
  )
  expect(decoded).toEqual(original)
  expect(testsOf(census)).toEqual({ decided: 0, kept: 0 })
  expect(code).toMatch(/\bV\b/)
})

// A loop whose dispatched flag is compared, `S = 1 === F ? 3 : 4`, with a `continue` two `if`s
// deep: once decided, both back edges fall through, from above, into the update state below them.
// Each goes there by a jump of its own, so the inner arm is a `continue` and the update the `for`
// clause.
test('a decided flag whose back edges meet at the update writes a for loop with continue', () => {
  const source = `
function walk(L) {
  var i, F, a, b, out = [];
  for (var S = 0; void 0 !== S;) {
    var N = 7 & S >> 1;
    switch (1 & S) {
      case 0:
        n(function () {
          0 == N
            ? (i = 0, F = 0, S = 1)
            : 1 == N
              ? (a = L[i], S = a ? 10 : 14)
              : 2 == N
                ? (F = 1, S = i < L.length ? 2 : void 0)
                : 3 == N
                  ? (out.push(b), S = 1)
                  : 5 == N
                    ? (b = a.p, S = b ? 6 : 14)
                    : (out.push(0), S = 1);
        }, this);
        break;
      case 1:
        n(function () {
          0 == N ? S = 1 === F ? 3 : 4 : (i++, S = 4);
        }, this);
        break;
    }
  }
  return out;
}`
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'walk([{ p: 1 }, 0, { p: 0 }, { p: 2 }]), walk([])',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.refusals).toEqual([])
  expect(testsOf(census).decided).toBe(1)
  expect(code).toMatch(/for \(i = 0; i < L\.length; i\+\+\)/)
  expect(code).toMatch(/continue;/)
  expect(code).not.toMatch(/\bF\b/)
})
