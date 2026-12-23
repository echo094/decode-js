// First-pass loop flags: hand-written loops in the fymodule flattening template (state = N << 1 |
// case), each decoded and run against its original. A flag whose every incoming value is proved
// folds: the update moves onto the back edge and the test leaves the loop's head; the flag's writes
// go only when nothing else reads it. The decode then writes the loop with its clauses, `for`.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const prelude = 'var Yl = Function.prototype.call, n = Yl.bind(Yl);'

// A flattened `for (i = 0; i < list.length; i++) { body }` whose update hides behind flag `F`;
// `extra` declares more locals and `tail` is what the function returns.
const flattened = ({ name, flag, body, extra = '', reset = '', tail }) => `
function ${name}(list) {
  var i, ${flag}${extra};
  for (var S = 0; void 0 !== S;) {
    var N = 1 & S >> 1;
    switch (1 & S) {
      case 0:
        n(function () {
          0 == N ? (i = 0, ${flag} = 0, S = 1) : (${body}, S = 1);
        }, this);
        break;
      case 1:
        n(function () {
          0 == N ? (${reset}${flag} && i++, ${flag} = 1, S = i < list.length ? 2 : 3) : S = void 0;
        }, this);
        break;
    }
  }
  return ${tail};
}`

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

const flagsOf = (census) =>
  census.loops.lowered.reduce(
    (sum, { flags }) => ({
      folded: sum.folded + flags.folded,
      kept: sum.kept + flags.kept,
    }),
    { folded: 0, kept: 0 },
  )

test('a flag nothing else reads folds away, writes included', () => {
  const source = flattened({
    name: 'double',
    flag: 'F',
    extra: ', out = []',
    body: 'out.push(list[i] * 2)',
    tail: 'out',
  })
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'double([1, 2, 3]), double([])',
  )
  expect(decoded).toEqual(original)
  expect(flagsOf(census)).toEqual({ folded: 1, kept: 0 })
  expect(code).not.toMatch(/F &&|F = [01]/)
  expect(code).toMatch(/for \(i = 0; i < list\.length; i\+\+\)/)
})

test('a flag read after the loop keeps its writes, and its test still folds', () => {
  const source = flattened({
    name: 'total',
    flag: 'R',
    extra: ', sum = 0',
    body: 'sum += list[i]',
    tail: '[sum, R]',
  })
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'total([4, 5]), total([])',
  )
  expect(decoded).toEqual(original)
  expect(flagsOf(census)).toEqual({ folded: 1, kept: 0 })
  expect(code).not.toMatch(/R &&/)
  // The write the read after the loop sees stays; `R = 0`, read only by the folded test, goes.
  expect(code).toMatch(/for \(i = 0; R = 1, i < list\.length; i\+\+\)/)
  expect(code).not.toMatch(/R = 0/)
})

test('a flag a closure reads keeps its writes', () => {
  const source = flattened({
    name: 'watch',
    flag: 'C',
    extra: ', seen = [], peek = function () { return C; }',
    body: 'seen.push(peek())',
    tail: 'seen',
  })
  const { code, original, decoded } = decodeAndRun(source, 'watch([7, 8])')
  expect(decoded).toEqual(original)
  expect(code).not.toMatch(/C &&/)
  expect(code).toMatch(/C = 1/)
})

// The counter step spelled as the flattening writes it: `i++`, or `i = i + n` with a literal `n`.
// A step by a variable is no plain counter step: the flag stays, the loop as it was.
test.each([
  ['i++', 1],
  ['(i = i + 1)', 1],
  ['(i = i + 2)', 1],
  ['(i = i + one)', 0],
])(
  'constant resets before a flag let a counter step move ahead of them: %s',
  (update, folded) => {
    const source = flattened({
      name: 'reset',
      flag: 'F',
      extra: ', out = [], t, one = 1',
      reset: 't = void 0, ',
      body: 'out.push(t === void 0)',
      tail: 'out',
    }).replace('F && i++', `F && ${update}`)
    expect(source).toContain(`F && ${update}`)
    const { code, census, original, decoded } = decodeAndRun(
      source,
      'reset([1, 2])',
    )
    expect(decoded).toEqual(original)
    expect(flagsOf(census).folded).toBe(folded)
    if (folded) expect(code).not.toMatch(/F &&/)
    else expect(code).toMatch(/F && \(i = i \+ one\)/)
  },
)

test('a flag a nested function writes is kept as it is', () => {
  const source = flattened({
    name: 'nested',
    flag: 'F',
    extra: ', out = [], set = function () { F = 1; }',
    body: 'out.push(list[i]), set()',
    tail: 'out',
  })
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'nested([1, 2])',
  )
  expect(decoded).toEqual(original)
  expect(flagsOf(census)).toEqual({ folded: 0, kept: 1 })
  // The flag stays in the loop's test, where the backend wrote it: an operator, not an `if`.
  expect(code).toMatch(/while \(F && i\+\+, F = 1, i < list\.length\)/)
})

// `for (i = 0; i < L.length; i++) { <body> }` with its update behind flag F, the states written in
// the template with `N = 7 & S >> 1`: `even` and `odd` are the arms of cases 0 and 1 after N = 0's,
// state 1 is the flag's head, and the body starts at state 2.
const branching = ({ name, even, odd }) => `
function ${name}(L) {
  var i, F, out = [];
  for (var S = 0; void 0 !== S;) {
    var N = 7 & S >> 1;
    switch (1 & S) {
      case 0:
        n(function () {
          0 == N ? (i = 0, F = 0, S = 1) : ${even};
        }, this);
        break;
      case 1:
        n(function () {
          0 == N ? (F && i++, F = 1, S = i < L.length ? 2 : void 0) : ${odd};
        }, this);
        break;
    }
  }
  return out;
}`

const updates = (code) => code.match(/i\+\+/g)?.length ?? 0

// A source `continue` before the body's last `if`: three back edges, all to the one update, the
// `for`'s update (the backend may write the `continue` as an `if` around the rest).
test('a source continue joins the back edges at the one update', () => {
  const source = branching({
    name: 'skip',
    even: '1 == N ? (S = L[i] ? 4 : 1) : (out.push(L[i]), S = L[i] > 1 ? 3 : 1)',
    odd: '(out.push("big"), S = 1)',
  })
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'skip([1, 0, 2, 0, 3]), skip([])',
  )
  expect(decoded).toEqual(original)
  expect(census.loops.refusals).toEqual([])
  expect(flagsOf(census)).toEqual({ folded: 1, kept: 0 })
  expect(updates(code)).toBe(1)
  expect(code).toMatch(/for \(i = 0; i < L\.length; i\+\+\)/)
})

// The body ends in an `if` with an else, both arms running code: both reach the one update, which
// follows the `if`.
test('an if with an else ending the body leaves one update after it', () => {
  const source = branching({
    name: 'size',
    even: '(S = L[i] > 1 ? 3 : 4)',
    odd: '(out.push("big"), S = 1)',
  }).replace(
    '0 == N ? (i = 0, F = 0, S = 1) :',
    '0 == N ? (i = 0, F = 0, S = 1) : 2 == N ? (out.push("small"), S = 1) :',
  )
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'size([1, 2, 0, 3]), size([])',
  )
  expect(census.loops.refusals).toEqual([])
  expect(decoded).toEqual(original)
  expect(flagsOf(census)).toEqual({ folded: 1, kept: 0 })
  expect(updates(code)).toBe(1)
})

// As above, with a source `continue` two `if`s deep: the update is the loop's continue target,
// which the last `if`'s arms each reach, and the update stays one `for` clause.
test('arms that continue to the one update leave it a for clause', () => {
  const source = branching({
    name: 'deep',
    even: '1 == N ? (S = L[i] ? 4 : 6) : 2 == N ? (S = L[i] > 5 ? 1 : 8) : 3 == N ? (S = L[i] > 1 ? 3 : 5) : (out.push("x"), S = 6)',
    odd: '1 == N ? (out.push("big"), S = 1) : (out.push("small"), S = 1)',
  })
  const { code, census, original, decoded } = decodeAndRun(
    source,
    'deep([1, 0, 2, 7, 3]), deep([])',
  )
  expect(census.loops.refusals).toEqual([])
  expect(decoded).toEqual(original)
  expect(flagsOf(census)).toEqual({ folded: 1, kept: 0 })
  expect(code).toMatch(/for \(i = 0; i < L\.length; i\+\+\)/)
  expect(updates(code)).toBe(1)
})
