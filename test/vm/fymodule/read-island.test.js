// Reading a bytecode island: a hand-written island in the fymodule template (the prelude's
// helpers, an interpreter fetching four words per instruction, a flag tree, a closure maker, a
// blob string cached by offset), read without running it: the frame roles, every instruction's
// effects, the string sites folded, the flow. A template with a handler of its own is also run, to show what
// the handler computes.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { findIslands } from '../../../src/vm/fymodule/islands/find-islands.js'
import { readPrelude } from '../../../src/vm/fymodule/islands/prelude.js'
import { readIsland } from '../../../src/vm/fymodule/islands/read-island.js'
import { handlers, program, words } from './island-template.js'

function read(source) {
  const ast = parse(source, { sourceType: 'script' })
  const { islands } = findIslands(ast)
  expect(islands).toHaveLength(1)
  const top = islands[0].functions[1]
  const helpers = readPrelude(top)
  return { helpers, read: readIsland(islands[0], top, helpers) }
}

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return context.RESULT
}

test("the prelude's helpers are proved from what sets them", () => {
  const { helpers } = read(program({ words }))
  expect(
    Object.fromEntries([...helpers].filter(([n]) => 'oaeutgsOqck'.includes(n))),
  ).toEqual({
    o: { kind: 'call' },
    a: { kind: 'apply' },
    e: { kind: 'push' },
    u: { kind: 'pop' },
    t: { kind: 'splice' },
    g: { kind: 'copy' },
    s: { kind: 'record', fields: ['t', 'v', 'a'] },
    O: { kind: 'unbound' },
    q: { kind: 'builtin', name: 'String.fromCharCode' },
    c: { kind: 'builtin', name: 'Uint16Array' },
    k: { kind: 'global-object' },
  })
})

test('the frame roles are read from the closure body, the prologue and the catch', () => {
  const { frame, dispatch } = read(program({ words })).read
  expect(frame).toMatchObject({
    pc: 'h',
    registers: 'r',
    arguments: 'd',
    scope: 'k',
    frameStacks: ['E', 'H'],
    reset: ['T'],
    returnFlag: 'V',
    exceptionFlag: 'm',
    returnTag: 'D',
  })
  expect(dispatch.operands).toEqual(['A', 'B', 'C'])
  expect([...dispatch.flags]).toEqual([
    ['x1', 1],
    ['x2', 2],
    ['x4', 4],
    ['x8', 8],
  ])
})

const ops = (effects) => effects.map((e) => e.op)

test('each instruction evaluates to its effects, the blob string folded', () => {
  const { instructions, strings } = read(program({ words })).read
  expect(instructions.get(0).effects).toMatchObject([
    { op: 'copy' },
    { op: 'closure', register: 0, entry: 10 },
  ])
  expect(instructions.get(1).effects).toEqual([
    { op: 'register', index: 1, value: { k: 'const', v: 5 } },
  ])
  expect(ops(instructions.get(2).effects)).toEqual(['push'])
  expect(ops(instructions.get(3).effects)).toEqual(['try-finally', 'register'])
  expect(instructions.get(3).effects[0].body.map((e) => e.op)).toEqual([
    'push',
    'push',
    'splice',
    'own-write',
    'call',
  ])
  expect(strings).toBe(1)
  expect(instructions.get(5).effects).toEqual([
    { op: 'register', index: 3, value: { k: 'const', v: 'hi' } },
  ])
  expect(instructions.get(7).effects).toMatchObject([{ op: 'pc' }])
  expect(ops(instructions.get(9).effects)).toEqual(['record', 'throw'])
})

// The sample's AND handler (its interpreter writes `a & b` through its complement) in the add
// slot: instruction 12 computes R0 & R1.
const spelled = (o) =>
  `i = r; f = C; U = r[A]; Q = r[B]; i[f] = ~(~(U ${o} Q) & ~(U ${o} Q));`

test("an AND handler spelled through its complement gives the AND's own value", () => {
  const source = program({
    words,
    handlers: { ...handlers, add: spelled('&') },
  })
  expect(run(source)).toEqual([0, 'hi'])
  expect(read(source).read.instructions.get(12).effects).toEqual([
    {
      op: 'register',
      index: 2,
      value: { k: 'op', o: '&', a: { k: 'reg', i: 0 }, b: { k: 'reg', i: 1 } },
    },
  ])
})

test('the complement of a sum is kept: there it is the sum made an int32', () => {
  const source = program({
    words,
    handlers: { ...handlers, add: spelled('+') },
  })
  const [effect] = read(source).read.instructions.get(12).effects
  expect(effect.value).toMatchObject({ k: 'un', o: '~' })
})

test('a handler raising to a power is read as every other operator is', () => {
  const add = 'i = r; f = C; U = r[A]; Q = r[B]; i[f] = U ** Q;'
  const source = program({ words, handlers: { ...handlers, add } })
  const [effect] = read(source).read.instructions.get(12).effects
  expect(effect.value).toMatchObject({ k: 'op', o: '**' })
})

// The sample's decimal load in the add slot: a number rounded to the digits operand B names.
const decimal = (x) =>
  `i = r; f = C; U = ${x}; U = Nm(U); U = fx(U, B); i[f] = Nm(U);`
const numberHelpers =
  'var Nm = Number, Dv = DataView, fx = Y(Nm.prototype.toFixed), gf = Y(Dv.prototype.getFloat32);'

test('a decimal loaded as a rounded Float32 is its number', () => {
  // The blob's words 2 and 3 are the Float32 nearest 0.1; instruction 12 loads it with one digit.
  const source = program({
    words: words.with(4 * 12 + 1, 4),
    blob: [104, 105, 0xcccd, 0x3dcc],
    extra: numberHelpers,
    owner: 'var P = new Dv(W.buffer);',
    handlers: { ...handlers, add: decimal('gf(P, A, !0)') },
  })
  expect(run(source)).toEqual([0.1, 'hi'])
  expect(read(source).read.instructions.get(12).effects).toEqual([
    { op: 'register', index: 2, value: { k: 'const', v: 0.1 } },
  ])
})

test('a run-time number rounded by the same calls keeps them', () => {
  const source = program({
    words,
    extra: numberHelpers,
    handlers: { ...handlers, add: decimal('r[A]') },
  })
  expect(run(source)).toEqual([5, 'hi'])
  const { helpers, read: r } = read(source)
  expect(helpers.get('fx')).toEqual({ kind: 'to-fixed' })
  expect(ops(r.instructions.get(12).effects)).toEqual([
    'call',
    'call',
    'call',
    'register',
  ])
})

test('the flow has one function per entry, a jump skips, the argument stack has its depth', () => {
  const { flow } = read(program({ words })).read
  expect(flow.functions.map((f) => f.entry)).toEqual([0, 10])
  const [root, closure] = flow.functions
  expect(root.successors.get(7)).toEqual([9])
  expect(root.states.has(8)).toBe(false)
  expect(root.states.get(3).depth.get('b')).toBe(1)
  expect(root.states.get(4).depth.get('b')).toBe(0)
  expect([...closure.states.keys()].sort((x, y) => x - y)).toEqual([
    10, 11, 12, 13,
  ])
})

test('a helper the program writes again is no helper: its pushes are calls, the stack unproved', () => {
  const source = program({
    words,
    extra: 'function later() { e = function () {}; }',
  })
  const { helpers, read: r } = read(source)
  expect(helpers.has('e')).toBe(false)
  expect(r).toMatchObject({ refusal: 'island-stack' })
})

test('a handler outside the vocabulary refuses its island', () => {
  const source = program({ words, load: 'for (;;) break;' })
  expect(read(source).read).toMatchObject({ refusal: 'island-handler' })
})

test('a word no constant sets refuses its island', () => {
  const named = [...words]
  named[5] = 'zz'
  expect(read(program({ words: named })).read).toMatchObject({
    refusal: 'island-word',
  })
})

test('a cached offset with two lengths is not folded', () => {
  const two = [...words.slice(0, 24), 8, 0, 1, 1, ...words.slice(28)]
  const { strings, instructions } = read(program({ words: two })).read
  expect(strings).toBe(0)
  expect(ops(instructions.get(5).effects)).toEqual(['read', 'if'])
})
