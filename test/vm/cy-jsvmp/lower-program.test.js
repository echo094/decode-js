// Lowering a program to the switch model: every program of the corpus, decoded by the shared backend
// and run, and short pieces of code written by hand for what is refused.
import { beforeAll, describe, expect, test } from 'vitest'
import * as t from '@babel/types'
import { findInterpreter } from '../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { decodeContainer } from '../../../src/vm/cy-jsvmp/decode.js'
import { runOracle } from '../jsconfuser-vm/support/oracle-runner.js'
import { encodedCell, makeCell, sourceNames } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { differences } from './support/differences.js'
import { parseScript, renamed } from './support/variants.js'

const run = (program) => runOracle(program, {}, { ordinaryGlobal: true })
// Refused: one cbb_ function inside another.
const refused = new Set(['differs-shared-nested'])
const programs = sourceNames.filter((name) => !refused.has(name))

// Statements and expressions the decode has as often as the source: a `continue`, a label or a
// `switch` may be written as an `if` that does the same.
const FORMS = {
  loop: /^(While|For|ForOf)Statement$/,
  doWhile: /^DoWhileStatement$/,
  forIn: /^ForInStatement$/,
  logical: /^LogicalExpression$/,
  catch: /^CatchClause$/,
  new: /^NewExpression$/,
}
function formsOf(source) {
  const counts = Object.fromEntries(
    [...Object.keys(FORMS), 'finally', 'condition'].map((form) => [form, 0]),
  )
  t.traverseFast(parseScript(source), (node) => {
    for (const [form, type] of Object.entries(FORMS))
      if (type.test(node.type)) counts[form] += 1
    if (node.type === 'TryStatement' && node.finalizer) counts.finally += 1
    if (/^(If|Conditional)/.test(node.type)) counts.condition += 1
    if (node.type === 'SwitchStatement') counts.switch = true
  })
  // Where there is a `switch` it may be written as conditions.
  if (counts.switch) delete counts.condition
  delete counts.switch
  return counts
}

describe.concurrent('every program of the corpus', () => {
  for (const name of programs)
    test(name, async () => {
      const cell = makeCell(name, 'main_pro')
      const encoded = await encodedCell(cell)
      const { output } = decodeEncoded(encoded)
      const { decoded = 'source', encoded: departs } = differences[name] ?? {}
      const value = { source: run(cell.source).value, encoded: departs }
      expect(run(output)).toEqual({
        ok: true,
        value: typeof decoded === 'string' ? value[decoded] : decoded,
      })
      expect(output).not.toMatch(/awcbb|for_in_xh|variablePool|zhili|cywindow/)
      expect(decodeEncoded(renamed(encoded)).output).toBe(output)
      if (differences[name]) return
      const forms = formsOf(output)
      const source = formsOf(cell.source)
      if (!('condition' in source)) delete forms.condition
      expect(forms).toEqual(source)
    })
})

test.each([
  [
    // Not `for (; n < 3; log.push('last'))`: a `return` through the finalizer is no `continue`.
    'the last statement of a loop a return leaves through a finalizer',
    'differs-exits-through-finally',
    /while \(\w+ < 3\) \{/,
  ],
  [
    // Not a bare `return`.
    'a break its finalizer overrides',
    'differs-overridden-exits',
    /if \(\w+ == 1\) \{\s*break;\s*\}/,
  ],
])('%s reads as in the source', async (title, name, form) => {
  const { output } = decodeEncoded(
    await encodedCell(makeCell(name, 'main_pro')),
  )
  expect(output).toMatch(form)
})

describe('code written by hand', () => {
  let operations
  beforeAll(async () => {
    const encoded = await encodedCell(makeCell('functions', 'main_pro'))
    operations = readHandlers(findInterpreter(parseScript(encoded)))
  })
  // Pool indexes by value; the code below names constants by them.
  const pool = [
    'x',
    1,
    null,
    0,
    2,
    'g',
    'k',
    'f',
    'in1',
    'length',
    3,
    'arguments',
    'bad',
  ]
  const listed = [...pool, 'for_in_xh_cbb_list1', 'other']
  const of = (value) => [10, listed.indexOf(value)]
  const name = (value) => [23, ...of(value), 181]
  const root = (...code) => ({
    pool: listed,
    entry: 'root',
    functions: new Map([
      [
        'root',
        {
          key: 'root',
          parent: null,
          names: [{ name: 'x', closure: null }],
          code: [1, ...code.flat()],
        },
      ],
    ]),
  })
  const lower = (...code) => decodeContainer(root(...code), operations)
  const refusal = (...code) => {
    try {
      lower(...code)
    } catch (error) {
      return error.code
    }
    return 'accepted'
  }

  test('a value that is not there', () => {
    expect(refusal(name('x'), of(1), 20)).toBe('accepted')
    expect(refusal(of(1), 20)).toBe('unbalanced-stack')
    // `g(); while (x) { var x = <nothing> }`: what is left of `g()` is no value of the loop's.
    const body = [23, 22, 0]
    const loop = [name('x'), 25, 5, body, 190, -11].flat()
    expect(refusal(name('g'), 150, 0, loop)).toBe('unbalanced-stack')
    // `var x = 1` leaves nothing for the next statement, `x + 1 -> x` its value.
    expect(refusal(of(1), 23, 22, 0, 60)).toBe('unbalanced-stack')
    expect(refusal(name('x'), of(1), 20, 23, 22, 0, 60)).toBe('accepted')
  })
  test('a value missing after paths meet', () => {
    // Code after a `return` is no path: `20` finds one value where it takes two.
    const thenReturns = [name('x'), 192, 4, of(1), 190, 5, of(1), of(1), -1]
    expect(refusal(...thenReturns, 20)).toBe('unbalanced-stack')
    expect(refusal(...thenReturns, 60)).toBe('accepted')
    expect(refusal(enumeration(), 60)).toBe('unbalanced-stack')
    // Code no path reaches is lowered from the depth before it, whatever it takes.
    expect(refusal(of(1), -1, 20)).toBe('accepted')
  })
  test('a scope that is no part of a name', () => {
    expect(refusal(23, 47, 181)).toBe('unresolved-name')
    expect(refusal(23, ...of(1), 181)).toBe('unresolved-name')
    expect(refusal(23, ...of('x'), 20)).toBe('unresolved-name')
    expect(refusal(23, ...of('g'), 55)).toBe('unresolved-name')
    expect(refusal(23, ...of('x'), 55)).toBe('accepted')
  })
  test('a part of no literal', () => {
    expect(refusal(105, of(1), 40)).toBe('accepted')
    expect(refusal(104, of(1), 40)).toBe('unbalanced-stack')
    expect(refusal(105, of('k'), of(1), 45)).toBe('unbalanced-stack')
  })
  test('a switch with two tests that match nothing', () => {
    const cases = (...tests) => [
      name('x'),
      ...tests,
      tests.flatMap((_, i) => of(i === tests.length - 1 ? 2 : 1)),
      [48, tests.length, 47, 47],
    ]
    expect(refusal(...cases(of(null), of(1), of(null)))).toBe('accepted')
    expect(refusal(...cases(of(null), of(null), of(null)))).toBe(
      'unread-switch',
    )
    expect(refusal(...cases(of(1), of(2)))).toBe('unread-switch')
  })

  // `for (x in x) <nothing>`, with the parts that make it one.
  const enumeration = ({
    counter = 'in1',
    key = counter,
    tested = counter,
    updated = counter,
    step = 26,
  } = {}) => {
    const index = listed.indexOf(counter)
    const list = name('for_in_xh_cbb_list1')
    const test = [...name(tested), ...list, ...of('length'), 181, 240]
    const target = [23, ...of('x'), ...list, ...name(key), 181, 90]
    const update = [23, step, listed.indexOf(updated)]
    const body = [...target, ...update]
    const { length } = [...test, ...body]
    return [
      [...name('x'), 57, 1, ...of(0), 23, 22, index],
      [...test, 25, body.length + 2, ...body, 190, -(length + 4)],
    ].flat()
  }
  test('a for...in', () => {
    expect(lower(enumeration()).output).toMatch(/for \(\w+ in \w+\)/)
    expect(refusal(enumeration({ key: 'other' }))).toBe('unread-for-in')
    expect(refusal(enumeration({ tested: 'other' }))).toBe('unread-for-in')
    expect(refusal(enumeration({ updated: 'other' }))).toBe('unread-for-in')
    expect(refusal(enumeration({ step: 22 }))).not.toBe('accepted')
    expect(refusal(name('x'), 57, 1, 47)).toBe('unread-for-in')
  })
  const operationsOf = (...code) =>
    lower(...code)
      .model.instructionsByFunction.get(0)
      .map(({ operation }) => operation)
  test('operations with a form of their own in the model', () => {
    const typeOf = operationsOf(name('g'), 49)
    expect(typeOf.map(({ kind }) => kind)).toContain('safe-typeof')
    expect(typeOf.map(({ kind }) => kind)).not.toContain('global-read')
    const voided = operationsOf(of(1), 56)
    expect(voided[1].value).toEqual({ kind: 'undefined' })
    // `new x.k()` calls no method.
    const constructed = operationsOf(name('x'), of('k'), 181, 46, 0)
    const call = constructed.find(({ kind }) => kind === 'call')
    expect(call).toMatchObject({
      mode: 'construct',
      receiver: { kind: 'none' },
    })
    // The names of variables are no constants of the program.
    const named = operationsOf(of(1), 23, 22, 0, name('x'), 60)
    const literals = named.map(({ value }) => value?.value)
    expect(literals.filter((value) => value !== undefined)).toEqual([1])
    // The root has no argument list.
    expect(operationsOf(name('arguments'), 60)[0].kind).toBe('global-read')
  })
  test('a condition whose arm updates a variable', () => {
    // g = x ? ++x : 1
    const update = [name('x'), of(1), 20, 23, 22, 0].flat()
    const arms = [name('x'), 192, 4, of(1), 190, 10, update]
    const { output } = lower(23, of('g'), arms.flat(), 292)
    expect(output).toMatch(/ \? .* : 1;/)
    // The same with a global, whose store is the arm's last operation.
    const global = [name('k'), of(1), 20, 23, 22, listed.indexOf('k')].flat()
    const stored = [name('x'), 192, 4, of(1), 190, 10, global].flat()
    expect(lower(23, of('g'), stored, 292).output).toMatch(/ \? .* : 1;/)
    // g = ++x && 1
    const logical = lower(23, of('g'), update, 51, 2, of(1), 292)
    expect(logical.output).toMatch(/ && 1;/)
  })
  test('the code after a try whose block always throws', () => {
    // try { throw 1 } catch (x) {} g()
    const handler = [23, of('x'), 197, 200].flat()
    const { output } = lower(195, 4, 5, 1, of(1), 58, 200, handler, 200, [
      ...name('g'),
      150,
      0,
    ])
    expect(output).toMatch(/\}\ng\(\);/)
  })
  test('the names of the registers', () => {
    const { names } = lower(of(1), 23, 22, 0)
    expect([...names.get(0).values()]).toEqual(['x'])
  })
})
