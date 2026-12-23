// The island programs written in place of their calls, after the register fold: template islands
// placed as a statement, in a sequence and in a logical's arm, decoded with `decodeFymodule` and
// run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { handlers, program } from './island-template.js'

const run = (source) => {
  const context = { RESULT: undefined }
  try {
    runInNewContext(source, context, { timeout: scriptTimeout })
  } catch (error) {
    return { threw: error.name, message: error.message }
  }
  return JSON.parse(JSON.stringify(context.RESULT))
}

// Slot 9 reads the host: R[C] = v[A]; slot 3 writes a member of the host: v[A][B] = R[C].
const hostHandlers = {
  ...handlers,
  argument: '(i = r)[f = C] = v[A];',
  jump: '(i = v[A])[f = B] = r[C];',
}

// R0 = v[1]; v[0] = R0; R1 = 7; return R1: the program's value, 7, reaches no one.
const words = [
  ...[9, 1, 0, 0],
  ...[2, 0, 0, 0],
  ...[0, 7, 0, 1],
  ...[4, 1, 0, 0],
]

const decoded = (around, extra = 'v[1] = "x";') => {
  const source = program({ words, extra, handlers: hostHandlers, around })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  return { source, code, census }
}

// The functions left: the template's outer one alone, where no wrapper is.
const functions = (code) => code.match(/function\b/g)?.length ?? 0

test('a program called as a statement is written in its place', () => {
  const { source, code, census } = decoded(['', ''])
  expect(census.programs).toEqual({ inlined: 1, kept: 0 })
  expect(code).toContain('v[0] = v[1];')
  expect(code).not.toContain('return 7')
  expect(code).not.toMatch(/\bfunction_\d+\b/)
  expect(functions(code)).toBe(1)
  expect(run(code)).toEqual(run(source))
})

test('a program in a sequence splits its statement around it', () => {
  const { source, code, census } = decoded([
    'v[5] = 1, v[6] = 2, ',
    ', v[7] = 3',
  ])
  expect(census.programs).toEqual({ inlined: 1, kept: 0 })
  expect(code).toMatch(
    /v\[5\] = 1, v\[6\] = 2;\s+v\[0\] = v\[1\];\s+v\[7\] = 3;/,
  )
  expect(run(code)).toEqual(run(source))
})

test('a program in the arm of a discarded && is an if', () => {
  const { source, code, census } = decoded([
    'v[5] = 1, v[1] && (v[6] = 2, ',
    '), v[7] = 3',
  ])
  expect(census.programs).toEqual({ inlined: 1, kept: 0 })
  expect(code).toMatch(/if \(v\[1\]\) \{\s+v\[6\] = 2;\s+v\[0\] = v\[1\];\s+\}/)
  expect(run(code)).toEqual(run(source))
})

test('a program in the arm of a discarded || is an if on the negated test', () => {
  const { source, code, census } = decoded(['v[9] || ', ''])
  expect(census.programs).toEqual({ inlined: 1, kept: 0 })
  expect(code).toMatch(/if \(!v\[9\]\) \{\s+v\[0\] = v\[1\];\s+\}/)
  expect(run(code)).toEqual(run(source))
})

test('a program whose value is read stays a call', () => {
  const { source, code, census } = decoded(['v[8] = ', ''])
  expect(census.programs).toEqual({ inlined: 0, kept: 1 })
  expect(run(code)).toEqual(run(source))
})

test('a program whose root only calls a closure it makes runs the closure body in place', () => {
  // R0 = closure (entry 3); R2 = R0(); return R2. The closure: v[0] = v[1]; return 7.
  const source = program({
    words: [
      ...[7, 2, 0, 0],
      ...[6, 0, 0, 2],
      ...[4, 2, 0, 0],
      ...[9, 1, 0, 0],
      ...[2, 0, 0, 0],
      ...[0, 7, 0, 1],
      ...[4, 1, 0, 0],
    ],
    extra: 'v[1] = "x";',
    handlers: hostHandlers,
  })
  const { code, census } = decodeFymodule(source)
  expect(census.programs).toEqual({ inlined: 1, kept: 0 })
  expect(code).toMatch(/v\[1\] = "x";\s+v\[0\] = v\[1\];\s+RESULT = v;/)
  expect(run(code)).toEqual(run(source))
})
