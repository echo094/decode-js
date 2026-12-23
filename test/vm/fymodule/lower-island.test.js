// Lowering a bytecode island to a program model: the hand-written island of the fymodule template
// read, lowered, written by the shared backend, put where the island's IIFE was, and run against
// the original.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { findIslands } from '../../../src/vm/fymodule/islands/find-islands.js'
import { readPrelude } from '../../../src/vm/fymodule/islands/prelude.js'
import { readIsland } from '../../../src/vm/fymodule/islands/read-island.js'
import { lowerIsland } from '../../../src/vm/fymodule/islands/lower.js'
import { emitVmSwitchProgram } from '../../../src/vm/switch/to-source.js'
import { handlers, program, tryHandlers, words } from './island-template.js'

function lower(source) {
  const ast = parse(source, { sourceType: 'script' })
  const [island] = findIslands(ast).islands
  const top = island.functions[1]
  const read = readIsland(island, top, readPrelude(top))
  expect(read.refusal).toBeUndefined()
  return { ast, island, lowered: lowerIsland(read) }
}

// The program with the island's IIFE statement replaced by the backend's program.
function decoded(source) {
  const { ast, island, lowered } = lower(source)
  expect(lowered.refusal).toBeUndefined()
  const { output } = emitVmSwitchProgram(lowered.model)
  const [statement] = parse(output, { sourceType: 'script' }).program.body
  t.traverseFast(ast, (node) => {
    if (!t.isBlockStatement(node)) return
    const at = node.body.findIndex(
      (s) =>
        t.isExpressionStatement(s) &&
        t.isUnaryExpression(s.expression) &&
        s.expression.argument.callee === island.owner,
    )
    if (at !== -1) node.body[at] = statement
  })
  return { code: generate(ast).code, output, model: lowered.model }
}

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return context.RESULT
}

test('the lowered island behaves as the island: the closure, the blob string, the jump', () => {
  const source = program({ words })
  const { code, output } = decoded(source)
  expect(run(code)).toEqual(run(source))
  expect(output).not.toMatch(/\bz\[|while \(true\)/)
  expect(output).toMatch(/v\[1\] = "hi"/)
})

test('an instruction no path reaches is in the model, and the backend drops it', () => {
  const { model, output } = decoded(program({ words }))
  // Instruction 8 writes v[2] from R1; only the jump at 7 passes it.
  const writes = [...model.instructionsByFunction.values()]
    .flat()
    .filter((c) => c.operation.kind === 'property-write')
  expect(writes.length).toBeGreaterThan(2)
  expect(output).not.toMatch(/v\[2\]/)
})

// The sample's "next argument" handler in the argument slot: a frame counter (the reset name `T`,
// 0 on entry) read, stepped, and the old or the new value used as the index.
const counted = (handler) =>
  program({ words: twoArguments, handlers: { ...handlers, argument: handler } })
// The template calling its closure with 5 and 7; the closure reads two arguments by the counter,
// stores each and returns their sum.
const twoArguments = [
  [7, 7, 0, 0], //  0  R0 = closure, entry 8
  [0, 5, 0, 1], //  1  R1 = 5
  [5, 1, 0, 0], //  2  push R1
  [0, 7, 0, 1], //  3  R1 = 7
  [5, 1, 0, 0], //  4  push R1
  [6, 2, 0, 2], //  5  R2 = R0(two arguments)
  [2, 0, 2, 0], //  6  v[0] = R2
  [4, 2, 0, 0], //  7  return R2
  [9, 0, 0, 0], //  8  R0 = the next argument
  [9, 0, 0, 1], //  9  R1 = the next argument
  [2, 1, 0, 0], // 10  v[1] = R0
  [2, 2, 1, 0], // 11  v[2] = R1
  [1, 0, 1, 2], // 12  R2 = R0 + R1
  [4, 2, 0, 0], // 13  return R2
].flat()

test('a counter stepped twice in one instruction, both values read', () => {
  const source = counted(
    `J = T; T += 1; T += 1; (i = r)[f = C] = d[J] + "," + d[T - 1];`,
  )
  expect(run(source)).toEqual([
    '5,7undefined,undefined',
    '5,7',
    'undefined,undefined',
  ])
  expect(run(decoded(source).code)).toEqual(run(source))
})

test('a counter stepped on one side of a run-time test only', () => {
  const source = counted(
    `J = T; if (d[0] == 5) T += 1; (i = r)[f = C] = d[J] + "," + d[T];`,
  )
  expect(run(source)).toEqual(['5,77,undefined', '5,7', '7,undefined'])
  expect(run(decoded(source).code)).toEqual(run(source))
})

test('a counter stepped twice is known two higher at the next instruction', () => {
  // The flow tracks the counter's constant, which decides the test: 2, then 4.
  const source = counted(
    'T += 1; T += 1; (i = r)[f = C] = T == 4 ? "four" : "other";',
  )
  expect(run(source)).toEqual(['otherfour', 'other', 'four'])
  expect(run(decoded(source).code)).toEqual(run(source))
})

test('a closure called twice runs twice', () => {
  const twice = [
    ...words.slice(0, 16), // 0-3: the closure, R1 = 5, push, call
    ...[5, 2, 0, 0], //  4  push R2
    ...[6, 1, 0, 2], //  5  R2 = R0(R2)
    ...[2, 0, 2, 0], //  6  v[0] = R2
    ...[3, 1, 0, 0], //  7  jump over 8
    ...words.slice(32), //  8 on: as before
  ]
  const source = program({ words: twice })
  expect(run(source)).toEqual([25])
  expect(run(decoded(source).code)).toEqual([25])
})

test('owner storage written with a run-time value is refused', () => {
  const source = program({
    words,
    // G is the owner's: only the frame code reads it, pushing it onto a frame stack.
    handlers: { ...handlers, hostWrite: 'G = r[B];' },
  })
  expect(lower(source).lowered).toMatchObject({ refusal: 'island-storage' })
})

test('a register written while its old value is still read keeps the old value: a swap', () => {
  const swap = [
    ...[0, 5, 0, 1], // 0  R1 = 5
    ...[0, 7, 0, 2], // 1  R2 = 7
    ...[1, 1, 2, 0], // 2  swap R1, R2 (the add handler replaced)
    ...[2, 0, 1, 0], // 3  v[0] = R1
    ...[2, 1, 2, 0], // 4  v[1] = R2
    ...[4, 1, 0, 0], // 5  return R1
    ...[7, 6, 0, 3], // 6  a closure (entry 7), so the frame shows its roles; never run
    ...[4, 0, 0, 0], // 7  the closure's body: return R0
  ]
  const source = program({
    words: swap,
    handlers: {
      ...handlers,
      add: 'J = r[A], (i = r)[f = A] = r[B], (i = r)[f = B] = J;',
    },
  })
  expect(run(source)).toEqual([7, 5])
  expect(run(decoded(source).code)).toEqual([7, 5])
})

// A bytecode try: the entry, the handler push into the body, the type test, the catch entry, the
// protocol's finally, the join; the body throws (or completes), the catch body reads the value.
const tryWords = (body) => [
  ...[7, 14, 0, 0], //  0  a closure, so the frame shows its roles (entry 15)
  ...[0, 5, 0, 1], //  1  R1 = 5
  ...[5, 0, 0, 0], //  2  try entry: a marker and a record slot
  ...[3, 9, 0, 0], //  3  handler push (handler 4); into the body at 10
  ...[17, 0, 0, 0], // 4  the handler: the record's type selects 5 (throw) or 6
  ...[3, 12, 0, 0], // 5  catch entry: handler push (finally 6); into the catch body at 13
  ...[16, 0, 0, 0], // 6  the protocol's finally
  ...[2, 1, 2, 0], //  7  join: v[1] = R2
  ...[4, 1, 0, 0], //  8  return R1
  ...[0, 0, 0, 0], //  9  (filler)
  ...body, //        10, 11  the body
  ...[0, 0, 0, 0], // 12  (filler)
  ...[18, 0, 0, 2], // 13  catch body: R2 = the caught value
  ...[6, 0, 0, 0], // 14  normal completion
  ...[4, 0, 0, 0], // 15  the closure's body: return R0
]

test('a bytecode try that throws runs its catch body; one that completes does not', () => {
  for (const [body, expected] of [
    [
      [...[1, 1, 0, 0], ...[6, 0, 0, 0]],
      [undefined, 5],
    ],
    [
      [...[2, 0, 1, 0], ...[6, 0, 0, 0]],
      [5, undefined],
    ],
  ]) {
    const source = program({
      words: tryWords(body),
      handlers: tryHandlers,
      withTry: true,
    })
    expect(run(source)).toEqual(expected)
    const { code, output } = decoded(source)
    expect(run(code)).toEqual(expected)
    expect(output).toMatch(/try \{/)
  }
})
