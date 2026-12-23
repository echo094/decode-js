// The island calls as the island lowering writes them: a method call reads its object once, and a
// helper the prelude captured is called by its own binding. Template islands decoded with
// `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { handlers, program, words } from './island-template.js'

const run = (source) => {
  const context = { RESULT: undefined, HOOKED: [] }
  try {
    runInNewContext(source, context, { timeout: scriptTimeout })
  } catch (error) {
    return { threw: error.name, message: error.message }
  }
  return JSON.parse(
    JSON.stringify({ result: context.RESULT, hooked: context.HOOKED }),
  )
}

const bytes = (text) => [...text].map((c) => c.charCodeAt(0))

const decoded = (options) => {
  const source = program(options)
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  return { source, code }
}

test('a method call whose handler reads its object twice is one method call', () => {
  // Slot 3, as the sample's: the method v[A][R[B]], called through the bound apply with v[A]
  // read again as the receiver and [R[C]] as the arguments; the result into R[C].
  const { source, code } = decoded({
    words: [
      ...[8, 0, 4, 0], // 0  R0 = "push"
      ...[0, 7, 0, 1], // 1  R1 = 7
      ...[3, 1, 0, 1], // 2  R1 = v[1][R0](R1)
      ...[2, 0, 1, 0], // 3  v[0] = R1
      ...[0, 9, 0, 2], // 4  R2 = 9
      ...[4, 2, 0, 0], // 5  return R2
    ],
    blob: bytes('push'),
    extra: 'v[1] = ["x"];',
    handlers: {
      ...handlers,
      jump: 'J = (J = v[A])[r[B]]; Q2 = v[A]; i = a(J, Q2, [r[C]]); (f = r)[C] = i;',
    },
  })
  expect(run(source).result).toEqual([2, ['x', 7]])
  expect(run(code)).toEqual(run(source))
  expect(code).toContain('v[1].push(')
  expect(code).not.toContain('Reflect')
})

test('a push through the bound helper calls the helper, which a later hook does not reach', () => {
  // Slot 3: e(v[A], R[B]), the prelude's bound push on a host array. After the prelude captured
  // push, the program replaces Array.prototype.push by a hook that records what it is given.
  const hook =
    'var P = Array.prototype.push; Array.prototype.push = function (x) { HOOKED[HOOKED.length] = x; return P.apply(this, arguments); };'
  const { source, code } = decoded({
    words: [
      ...[8, 0, 2, 0], // 0  R0 = "mk"
      ...[3, 1, 0, 0], // 1  e(v[1], R0)
      ...[0, 9, 0, 2], // 2  R2 = 9
      ...[4, 2, 0, 0], // 3  return R2
    ],
    blob: bytes('mk'),
    extra: 'v[1] = [];' + hook,
    handlers: { ...handlers, jump: 'e(v[A], r[B]);' },
  })
  expect(run(source).result).toEqual([null, ['mk']])
  expect(run(source).hooked).not.toContain('mk')
  expect(run(code).result).toEqual(run(source).result)
  expect(run(code).hooked).not.toContain('mk')
  expect(code).toContain('e(v[1], "mk")')
})

test('a call with a receiver through the bound apply calls the helper', () => {
  // Slot 3: R[C] = a(v[A], v[B], [R[C]]): a host function with a host object as `this`.
  const { source, code } = decoded({
    words: [
      ...[0, 7, 0, 1], // 0  R1 = 7
      ...[3, 3, 1, 1], // 1  R1 = a(v[3], v[1], [R1])
      ...[2, 0, 1, 0], // 2  v[0] = R1
      ...[0, 9, 0, 2], // 3  R2 = 9
      ...[4, 2, 0, 0], // 4  return R2
    ],
    extra: 'v[1] = { k: 5 }; v[3] = function (x) { return this.k + x; };',
    handlers: { ...handlers, jump: '(f = r)[C] = a(v[A], v[B], [r[C]]);' },
  })
  expect(run(source).result[0]).toBe(12)
  expect(run(code).result[0]).toBe(12)
  expect(code).toMatch(/\ba\(v\[3\], v\[1\], \[/)
  expect(code).not.toContain('Reflect')
})

test('an array the handler pushes onto, then constructs with, is one array', () => {
  // Slot 3, the interpreter's `new F(...args)`: the arguments pushed onto a fresh [null] through
  // the bound apply of push, then `new (bind.apply(F, that array))()`. Written as two literals, the
  // construction would receive none of them.
  const { source, code } = decoded({
    words: [
      ...[8, 0, 3, 0], // 0  R0 = "0+$"
      ...[3, 0, 3, 1], // 1  R1 = new v[3](R0)
      ...[2, 0, 1, 0], // 2  v[0] = R1
      ...[0, 9, 0, 2], // 3  R2 = 9
      ...[4, 2, 0, 0], // 4  return R2
    ],
    blob: bytes('0+$'),
    extra:
      'var dl = Function.prototype.bind; v[3] = function (x) { this.x = x; };',
    handlers: {
      ...handlers,
      jump: 'J = [null]; a(sl, J, [r[A]]); (f = r)[C] = new (a(dl, v[B], J))();',
    },
  })
  expect(run(source).result[0]).toEqual({ x: '0+$' })
  expect(run(code).result).toEqual(run(source).result)
  // The compiler's construct, written as the source's.
  expect(code).toContain('new v[3]("0+$")')
  expect(code).not.toContain('a(sl,')
})

test('an array made into a register is the one later instructions push onto and store', () => {
  // Slot 3 makes R[C] = []; slot 1 pushes R[B] onto R[A] by the bound push; v[0] = R1 stores it.
  const { source, code } = decoded({
    words: [
      ...[8, 0, 2, 0], // 0  R0 = "mk"
      ...[3, 0, 0, 1], // 1  R1 = []
      ...[1, 1, 0, 0], // 2  e(R1, R0)
      ...[2, 0, 1, 0], // 3  v[0] = R1
      ...[0, 9, 0, 2], // 4  R2 = 9
      ...[4, 2, 0, 0], // 5  return R2
    ],
    blob: bytes('mk'),
    handlers: {
      ...handlers,
      jump: '(i = r)[f = C] = [];',
      add: 'e(r[A], r[B]);',
    },
  })
  expect(run(source).result[0]).toEqual(['mk'])
  expect(run(code).result).toEqual(run(source).result)
  // The push onto the register's fresh array, written as the source's literal.
  expect(code).toContain('v[0] = ["mk"];')
})

test('an argument counter leaves nothing of its step', () => {
  // The closure reads its argument by the counter `T`, stepped after the read.
  const { source, code } = decoded({
    words,
    handlers: {
      ...handlers,
      argument: 'J = 0; J = T; T += 1; Q2 = J; (i = r)[f = C] = d[Q2];',
    },
  })
  expect(run(source).result).toEqual([15, 'hi'])
  expect(run(code)).toEqual(run(source))
  expect(code).toMatch(/\{\s*return \w+\[0\] \+ 10;/)
})

// Slot 9 reads the host: R[C] = v[A]; slot 3 reads a member: R[C] = R[A][R[B]].
const memberHandlers = {
  ...handlers,
  argument: '(i = r)[f = C] = v[A];',
  jump: '(i = r)[f = C] = r[A][r[B]];',
}

test('a method one instruction reads and a later one calls is a method call', () => {
  // The flag tree has no free slot, so slot 6 is the call `R[C] = a(R[0], R[B], [R[A]])`. v[1] is a
  // getter that counts its reads: the island reads it once, and so must the decode.
  const { source, code } = decoded({
    words: [
      ...[9, 1, 0, 1], // 0  R1 = v[1]
      ...[8, 0, 4, 2], // 1  R2 = "join"
      ...[3, 1, 2, 0], // 2  R0 = R1[R2]
      ...[0, 7, 0, 3], // 3  R3 = 7
      ...[6, 3, 1, 4], // 4  R4 = a(R0, R1, [R3])
      ...[2, 0, 4, 0], // 5  v[0] = R4
      ...[0, 9, 0, 5], // 6  R5 = 9
      ...[4, 5, 0, 0], // 7  return R5
    ],
    blob: bytes('join'),
    extra: `var reads = 0;
      Object.defineProperty(v, 1, { get: function () {
        reads++;
        return { n: 5, join: function (x) { return [this.n, x, arguments.length, reads]; } };
      } });`,
    handlers: {
      ...memberHandlers,
      call: '(i = r)[f = C] = a(r[0], r[B], [r[A]]);',
    },
    result: 'v[0]',
  })
  expect(run(source).result).toEqual([5, 7, 1, 1])
  expect(run(code)).toEqual(run(source))
  expect(code).toContain('v[0] = v[1].join(7);')
})

test('a method called on another object keeps the helper', () => {
  const { source, code } = decoded({
    words: [
      ...[9, 1, 0, 1], // 0  R1 = v[1]
      ...[8, 0, 4, 2], // 1  R2 = "join"
      ...[3, 1, 2, 0], // 2  R0 = R1[R2]
      ...[9, 2, 0, 6], // 3  R6 = v[2]
      ...[0, 7, 0, 3], // 4  R3 = 7
      ...[6, 3, 6, 4], // 5  R4 = a(R0, R6, [R3])
      ...[2, 0, 4, 0], // 6  v[0] = R4
      ...[0, 9, 0, 5], // 7  R5 = 9
      ...[4, 5, 0, 0], // 8  return R5
    ],
    blob: bytes('join'),
    extra:
      'v[1] = { n: 5, join: function (x) { return this.n + x; } }; v[2] = { n: 20 };',
    handlers: {
      ...memberHandlers,
      call: '(i = r)[f = C] = a(r[0], r[B], [r[A]]);',
    },
  })
  expect(run(source).result[0]).toBe(27)
  expect(run(code)).toEqual(run(source))
  expect(code).toMatch(/\ba\(v\[1\]\.join, v\[2\], \[7\]\)/)
})
