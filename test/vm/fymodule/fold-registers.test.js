// The island programs' register temporaries folded into their one use, after the island decode:
// template islands decoded with `decodeFymodule` and run against their originals.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { parse } from '@babel/parser'
import traverse from '@babel/traverse'
import { generate } from '@babel/generator'
import { foldIslandRegisters } from '../../../src/vm/fymodule/fold-temporaries.js'
import {
  globalObject,
  globalRead,
  handlers,
  program,
} from './island-template.js'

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

const decoded = (words, extra = 'v[1] = "x";') => {
  const source = program({ words, extra, handlers: hostHandlers })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  return { source, code, census }
}

test('a host value moved into a host slot is written as one assignment', () => {
  const { source, code, census } = decoded([
    ...[9, 1, 0, 0], // 0  R0 = v[1]
    ...[2, 0, 0, 0], // 1  v[0] = R0
    ...[0, 7, 0, 1], // 2  R1 = 7
    ...[4, 1, 0, 0], // 3  return R1
  ])
  expect(code).toContain('v[0] = v[1];')
  expect(code).not.toContain('let ')
  expect(census.registers.folded).toBeGreaterThan(0)
  expect(run(code)).toEqual(run(source))
})

test('a chain of temporaries folds into one expression', () => {
  const { source, code } = decoded([
    ...[9, 1, 0, 0], // 0  R0 = v[1]
    ...[0, 7, 0, 1], // 1  R1 = 7
    ...[1, 0, 1, 2], // 2  R2 = R0 + R1
    ...[2, 0, 2, 0], // 3  v[0] = R2
    ...[4, 1, 0, 0], // 4  return R1
  ])
  expect(code).toContain('v[0] = v[1] + 7;')
  expect(code).not.toContain('let ')
  expect(run(code)).toEqual(run(source))
})

test("a call folds into its use in JavaScript's order, which reads the use's object first", () => {
  // The registers are the compiler's: the source is `v[1][0] = v[3]()`, which reads v[1] before the
  // call. This island's compiler order (the call first) is one that changes behaviour, which the
  // compiler's add-ons never do: the decode writes the source expression, JavaScript's order.
  const { source, code } = decoded(
    [
      ...[9, 3, 0, 0], // 0  R0 = v[3]
      ...[6, 0, 0, 1], // 1  R1 = R0()
      ...[3, 1, 0, 1], // 2  v[1][0] = R1
      ...[0, 9, 0, 2], // 3  R2 = 9
      ...[4, 2, 0, 0], // 4  return R2
    ],
    'v[1] = ["old"]; v[3] = function () { v[1] = ["new"]; return 5; };',
  )
  expect(run(source)[1]).toEqual([5])
  expect(code).toContain('v[1][0] = (0, v[3])();')
  expect(run(code)[1]).toEqual(['new'])
})

test('a host slot folded into a callee is called without its object as this', () => {
  // R0 = v[3]; R0() calls with no receiver: `v[3]()` would pass v as `this`.
  const { source, code } = decoded(
    [
      ...[9, 3, 0, 0], // 0  R0 = v[3]
      ...[6, 0, 0, 1], // 1  R1 = R0()
      ...[2, 0, 1, 0], // 2  v[0] = R1
      ...[0, 9, 0, 2], // 3  R2 = 9
      ...[4, 2, 0, 0], // 4  return R2
    ],
    'v[3] = function () { return this === v ? "slot" : "plain"; };',
  )
  expect(run(source)[0]).toBe('plain')
  expect(code).toContain('v[0] = (0, v[3])();')
  expect(run(code)).toEqual(run(source))
})

test('a value folds past a member read before it', () => {
  // The write v[1][0] = R0 reads v[1] before R0: the source `v[1][0] = v[2]`.
  const { source, code } = decoded(
    [
      ...[9, 2, 0, 0], // 0  R0 = v[2]
      ...[3, 1, 0, 0], // 1  v[1][0] = R0
      ...[0, 9, 0, 2], // 2  R2 = 9
      ...[4, 2, 0, 0], // 3  return R2
    ],
    'v[1] = ["old"]; v[2] = 5;',
  )
  expect(code).toContain('v[1][0] = v[2];')
  expect(run(code)).toEqual(run(source))
})

test('a host slot held in a register read twice is read at each place', () => {
  const { source, code } = decoded(
    [
      ...[9, 1, 0, 0], // 0  R0 = v[1]
      ...[1, 0, 0, 1], // 1  R1 = R0 + R0
      ...[2, 0, 1, 0], // 2  v[0] = R1
      ...[0, 7, 0, 2], // 3  R2 = 7
      ...[4, 2, 0, 0], // 4  return R2
    ],
    'v[1] = 4;',
  )
  expect(code).toContain('v[0] = v[1] + v[1];')
  expect(run(code)).toEqual(run(source))
})

test('a closure made into a register nothing reads is not written', () => {
  // Making a function runs nothing: the write the compiler added, of a value no one reads, goes.
  const source = program({
    words: [
      ...[7, 2, 0, 1], // 0  R1 = a closure (entry 3), never read
      ...[0, 9, 0, 2], // 1  R2 = 9
      ...[4, 2, 0, 0], // 2  return R2
      ...[4, 0, 0, 0], // 3  the closure's body: return R0
    ],
  })
  const { code, census } = decodeFymodule(source)
  expect(census.islands.decoded).toHaveLength(1)
  expect(code).not.toMatch(/\br_\d+_\d+\w* = function/)
  expect(run(code)).toEqual(run(source))
})

test('a constant message folds into its throw, though the throw reads ReferenceError first', () => {
  // R0 = the blob's "nope", R1 = the global named R0: absent, so the interpreter's throw.
  const source = program({
    words: [...[8, 0, 4, 0], ...[9, 0, 0, 1], ...[4, 1, 0, 0]],
    blob: [...'nope'].map((c) => c.charCodeAt(0)),
    extra: globalObject,
    handlers: { ...handlers, argument: globalRead },
  })
  const { code } = decodeFymodule(source)
  expect(code).toContain('throw new ReferenceError("nope is not defined");')
  expect(run(code)).toEqual(run(source))
})

test('a write a later write reads before replacing does not fold into its first read', () => {
  // R0 = v[1]; v[0] = R0; R1 = 7; R0 = R1 + R0; v[2] = R0. The write of R0 reaches two reads:
  // `v[0] = R0` and the R0 inside `R0 = R1 + R0`, whose assignment happens after its right side.
  const { source, code } = decoded([
    ...[9, 1, 0, 0], // 0  R0 = v[1]
    ...[2, 0, 0, 0], // 1  v[0] = R0
    ...[0, 7, 0, 1], // 2  R1 = 7
    ...[1, 1, 0, 0], // 3  R0 = R1 + R0
    ...[2, 2, 0, 0], // 4  v[2] = R0
    ...[4, 1, 0, 0], // 5  return R1
  ])
  expect(code).toMatch(/(\w+) = v\[1\];\s+v\[0\] = \1;/)
  expect(run(code)).toEqual(run(source))
})

// The register run alone on a hand-built program call: its program function holds a function
// whose `let` is a register, as the backend writes them. `helpers` is what the prelude proved of the
// host's names.
const registerRun = (body, helpers = []) => {
  const ast = parse(
    `function host(o, v, a) { (function () { (function () { let r; ${body} })(); })(); }`,
  )
  let call
  traverse(ast, {
    CallExpression(path) {
      call = path.node
      path.stop()
    },
  })
  const census = foldIslandRegisters(ast, [
    { call, top: ast.program.body[0], helpers: new Map(helpers) },
  ])
  return { census, code: generate(ast, { compact: true }).code }
}

test('a register an if tests folds where its body writes it again before reading', () => {
  const { census, code } = registerRun(
    'r = o.k; if (r === 1) { r = [2]; v[0] = r; v[1] = r; }',
  )
  expect(census.folded).toBe(1)
  expect(code).toContain('if(o.k===1){r=[2];v[0]=r;v[1]=r;}')
})

test('a register an if tests and its body reads is kept', () => {
  const { census, code } = registerRun('r = o.k; if (r === 1) { v[0] = r; }')
  expect(census.folded).toBe(0)
  expect(code).toContain('r=o.k;if(r===1){v[0]=r;}')
})

test('a register an if tests folds where its body wrote it again before a nested read', () => {
  const { census, code } = registerRun(
    'r = o.k; if (r === 1) { r = [2]; v[1] = r; if (o.j) { v[0] = r; } }',
  )
  expect(census.folded).toBe(1)
  expect(code).toContain('if(o.k===1){r=[2];v[1]=r;if(o.j){v[0]=r;}}')
})

// `r` is read again after the call, so it stays a register.
const callThrough = (call, { helper = 'apply', before = '' } = {}) =>
  registerRun(`${before}r = o(); v[0] = ${call}; v[1] = r;`, [
    ['a', { kind: helper }],
  ]).code

test('a call through the prelude apply of a method read off its receiver is a method call', () => {
  expect(callThrough('a(r.k, r, [1, 2])')).toContain('v[0]=r.k(1,2);')
  expect(callThrough('a(r[v[3]], r, [])')).toContain('v[0]=r[v[3]]();')
})

test('a call through a helper that is not a method call keeps the helper', () => {
  const kept = (call, options) =>
    expect(callThrough(call, options)).toContain(
      `v[0]=${call.replace(/ /g, '')};`,
    )
  // The arguments are no plain list.
  kept('a(r.k, r, v)')
  kept('a(r.k, r, [...v])')
  kept('a(r.k, r, [1], 2)')
  // The callee is no member of the receiver.
  kept('a(r, r, [1])')
  kept('a(r?.k, r, [1])')
  kept('a(q.k, r, [1])', { before: 'let q = o(); ' })
  // The object is no register.
  kept('a(o.k, o, [1])')
  // The name is not the prelude's own, or not its apply.
  kept('a(r.k, r, [1])', { before: 'var a = v[2]; ' })
  kept('a(r.k, r, [1])', { helper: 'call' })
})
