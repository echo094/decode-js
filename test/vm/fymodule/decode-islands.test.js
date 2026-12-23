// The island decode in the fymodule decode: each island of the fymodule template read, lowered,
// written by the shared backend in place of its owner's IIFE, and run against the original.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { findIslands } from '../../../src/vm/fymodule/islands/find-islands.js'
import * as t from '@babel/types'
import {
  globalObject,
  globalRead,
  handlers,
  program,
  words,
} from './island-template.js'

const run = (source) => {
  const context = { RESULT: undefined }
  try {
    runInNewContext(source, context, { timeout: scriptTimeout })
  } catch (error) {
    return { threw: error.name }
  }
  return context.RESULT
}

const islandsIn = (code) =>
  findIslands(parse(code, { sourceType: 'script' })).islands.length

test('the decode writes each island as its program in place of its IIFE', () => {
  const source = program({ words })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(census.islands.refusals).toEqual([])
  expect(islandsIn(code)).toBe(0)
  expect(run(source)).toEqual([15, 'hi'])
  expect(run(code)).toEqual([15, 'hi'])
})

test('the root starts at the PC the owner starts its interpreter at', () => {
  // Instruction 0 writes v[2]; the owner starts at 1. The closure's entry moves with the words.
  const shifted = [...[2, 2, 1, 0], ...words]
  shifted[4 + 1] += 1
  const source = program({ words: shifted, start: 1 })
  const { code } = decodeFymodule(source)
  expect(run(source)).toEqual([15, 'hi'])
  expect(run(code)).toEqual([15, 'hi'])
})

test('an error the interpreter gives up on is thrown by the program as by the owner', () => {
  const throws = [
    ...[6, 0, 0, 2], // 0  R2 = R0(), R0 never set: a TypeError
    ...[4, 2, 0, 0], // 1  return R2
    ...[7, 2, 0, 3], // 2  a closure (entry 3), so the frame shows its roles; never run
    ...[4, 0, 0, 0], // 3  the closure's body: return R0
  ]
  const source = program({ words: throws })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(run(source)).toEqual({ threw: 'TypeError' })
  expect(run(code)).toEqual({ threw: 'TypeError' })
})

test('an owner statement that acts outside the owner keeps the island as it is', () => {
  const source = program({ words, owner: 'v[9] = 1;' })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.refusals).toMatchObject([{ code: 'island-owner' }])
  expect(islandsIn(code)).toBe(1)
  expect(run(code)).toEqual(run(source))
})

// Slot 3 as the sample's conditional jump: by A where R[B] is falsy, or by A where it is truthy.
const jumpUnless = { ...handlers, jump: 'h += r[B] ? 0 : A;' }
const jumpIf = { ...handlers, jump: 'h += r[B] ? A : 0;' }

test('a conditional jump is an if', () => {
  const branch = (value) =>
    program({
      words: [
        ...[9, 1, 0, 0], // 0  R0 = v[1]
        ...[3, 2, 0, 0], // 1  unless R0, jump to 4
        ...[0, 7, 0, 1], // 2  R1 = 7
        ...[2, 0, 1, 0], // 3  v[0] = R1
        ...[0, 9, 0, 2], // 4  R2 = 9
        ...[2, 2, 2, 0], // 5  v[2] = R2
        ...[4, 2, 0, 0], // 6  return R2
        ...[7, 7, 0, 3], // 7  a closure (entry 8), so the frame shows its roles; never run
        ...[4, 0, 0, 0], // 8  the closure's body: return R0
      ],
      extra: `v[1] = ${value};`,
      handlers: { ...jumpUnless, argument: '(i = r)[f = C] = v[A];' },
    })
  for (const [value, expected] of [
    [1, [7, 1, 9]],
    [0, [undefined, 0, 9]],
  ]) {
    const { code, census } = decodeFymodule(branch(value))
    expect(census.islands.decoded).toHaveLength(1)
    expect(code).toMatch(/if \(v\[1\]\) \{/)
    expect([...run(branch(value))]).toEqual(expected)
    expect([...run(code)]).toEqual(expected)
  }
})

test('a conditional jump back is a loop', () => {
  const source = program({
    words: [
      ...[0, 3, 0, 0], //  0  R0 = 3
      ...[0, -1, 0, 1], // 1  R1 = -1
      ...[0, 0, 0, 2], //  2  R2 = 0
      ...[1, 2, 0, 2], //  3  R2 = R2 + R0
      ...[1, 0, 1, 0], //  4  R0 = R0 + R1
      ...[3, -3, 0, 0], // 5  if R0, jump to 3
      ...[2, 0, 2, 0], //  6  v[0] = R2
      ...[4, 2, 0, 0], //  7  return R2
      ...[7, 8, 0, 3], //  8  a closure (entry 9), so the frame shows its roles; never run
      ...[4, 0, 0, 0], //  9  the closure's body: return R0
    ],
    handlers: jumpIf,
  })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(run(source)).toEqual([6])
  expect(run(code)).toEqual([6])
  expect(code).toMatch(/do \{/)
})

// A global read through the global object: the name a blob string ("Infinity" at 0, "nope" at
// byte 16, "undefined" at byte 24), then R1 = the global, v[0] = R1, v[1] = 7. The interpreter's check is kept: a missing
// name throws its ReferenceError, with its message.
const blob = [...'Infinity', ...'nope', ...'undefined'].map((c) =>
  c.charCodeAt(0),
)
const readGlobal = (offset, length) =>
  program({
    words: [
      ...[8, offset, length, 0], // 0  R0 = blob(offset, length)
      ...[9, 0, 0, 1], //           1  R1 = the global named R0
      ...[2, 0, 1, 0], //           2  v[0] = R1
      ...[0, 7, 0, 2], //           3  R2 = 7
      ...[2, 1, 2, 0], //           4  v[1] = R2
      ...[4, 2, 0, 0], //           5  return R2
    ],
    blob,
    extra: globalObject,
    handlers: { ...handlers, argument: globalRead },
  })

const outcome = (source) => {
  const context = { RESULT: undefined }
  try {
    runInNewContext(source, context, { timeout: scriptTimeout })
  } catch (error) {
    return { threw: error.name, message: error.message }
  }
  return context.RESULT
}

// Each check of the global object written as a guard: the throw its body, no else; and the
// write of v[0] under no `if`.
const flatChecks = (code) => {
  const ast = parse(code, { sourceType: 'script' })
  const checks = []
  let nestedWrite = false
  t.traverseFast(ast, (node) => {
    if (!t.isIfStatement(node)) return
    const test = t.isUnaryExpression(node.test, { operator: '!' })
      ? node.test.argument
      : node.test
    if (
      t.isBinaryExpression(test, { operator: 'in' }) &&
      t.isIdentifier(test.right, { name: 'Kg' })
    )
      checks.push(
        !node.alternate &&
          t.isThrowStatement(node.consequent.body?.at(-1) ?? node.consequent),
      )
    t.traverseFast(node, (inner) => {
      if (
        t.isAssignmentExpression(inner) &&
        t.isMemberExpression(inner.left) &&
        t.isIdentifier(inner.left.object, { name: 'v' })
      )
        nestedWrite = true
    })
  })
  return { checks, nestedWrite }
}

test('a global read keeps its check through the global object, written as a guard', () => {
  const source = readGlobal(0, 8)
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(outcome(source)).toEqual([Infinity, 7])
  expect(outcome(code)).toEqual(outcome(source))
  expect(code).toContain('"Infinity" in Kg')
  expect(flatChecks(code)).toEqual({ checks: [true], nestedWrite: false })
})

test("a global the environment lacks throws the interpreter's ReferenceError", () => {
  const source = readGlobal(16, 4)
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(outcome(source)).toEqual({
    threw: 'ReferenceError',
    message: 'nope is not defined',
  })
  expect(outcome(code)).toEqual(outcome(source))
})

test('a read of the global named undefined is the constant: its check can never miss', () => {
  const source = readGlobal(24, 9)
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(outcome(source)).toEqual([undefined, 7])
  expect(outcome(code)).toEqual(outcome(source))
  expect(code).not.toContain(' in Kg')
  expect(code).not.toContain('Kg.undefined')
})

// A slot-state loop over `w[]` whose state the island writes: its interpreter writes `w[A]`, a
// dynamic index, so the first walk leaves the loop one switch level; once the island is decoded
// its program writes `w[5] = 1`, and the walk after the islands lowers the loop.
const stateWords = [
  ...[0, 1, 0, 1], // 0  R1 = 1
  ...[2, 5, 1, 0], // 1  w[5] = R1
  ...[4, 1, 0, 0], // 2  return R1
  ...[7, 3, 0, 2], // 3  a closure (entry 4), so the frame shows its roles; never run
  ...[4, 0, 0, 0], // 4  the closure's body: return R0
]
const slotLoop = (inner) => [
  `for (w[1] = 0; void 0 !== w[1];) {
    var T = 1 & w[1];
    switch (T) {
      case 0: ${inner[0]}`,
  `; v[0] = "ran"; w[1] = 1; break;
      case 1: w[1] = void 0; break;
    }
  }`,
]
// The result reads `v` by a literal index, so every slot array is admitted to the slot program.
const islandState = (around) =>
  program({
    words: stateWords,
    extra: 'var w = [];',
    handlers: { ...handlers, hostWrite: 'w[A] = r[B];' },
    around,
    result: '[v[0]]',
  })

test('a slot loop whose state only an island writes is lowered once the island is decoded', () => {
  const source = islandState(slotLoop(['']))
  const { code, census } = decodeFymodule(source)
  expect(census.loops.switched).toHaveLength(1)
  expect(census.islands.decoded).toHaveLength(1)
  expect(census.slotProgram).toMatchObject({ written: true })
  expect(code).not.toMatch(/switch \(/)
  // The arrays are the slot program's registers; the loop's state goes with its loop.
  expect(code).not.toMatch(/\b[vw]\[/)
  expect(run(code)).toEqual(run(source))
})

test('a switched loop copied into an outer switched loop is lowered after the islands', () => {
  // The inner loop over w[2] sits in a case of the outer loop over w[1]; the outer switch level
  // copies its cases, the inner loop with them.
  const inner = [
    `for (w[2] = 0; void 0 !== w[2];) {
      var Q = 1 & w[2];
      switch (Q) {
        case 0: `,
    `; w[2] = 1; break;
        case 1: w[2] = void 0; break;
      }
    }`,
  ]
  const [open, close] = slotLoop([''])
  const source = islandState([open + inner[0], inner[1] + close])
  const { code, census } = decodeFymodule(source)
  expect(census.loops.switched).toHaveLength(2)
  expect(census.slotProgram).toMatchObject({ written: true })
  expect(code).not.toMatch(/switch \(/)
  expect(run(code)).toEqual(run(source))
})
