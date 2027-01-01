// Which stores of the compiler of jsvmp.com are updates. The service cannot be run here, so its code is
// written out: the shapes are those it gave for each form in December 2026.
import { describe, expect, test } from 'vitest'
import { discardsStatements, markUpdates } from '../../../src/vm/cy-jsvmp/code/counted-updates.js'

const STORED = { kind: 'assign', leaves: 'value' }
const WORDS = {
  scope: { kind: 'scope' },
  get: { kind: 'read' },
  pop: { kind: 'discard' },
  '+': { kind: 'binary', operator: '+' },
  '-': { kind: 'binary', operator: '-' },
  set: STORED,
  call: { kind: 'call' },
  jump: { kind: 'jump' },
}

// `&x` is the place of a variable, `x` its value, a quoted word or a number a constant.
function codeOf(text) {
  const pool = []
  const instructions = []
  const add = (operation, operands) => {
    const pc = instructions.at(-1)?.end ?? 0
    instructions.push({ pc, end: pc + 1 + operands.length, operation, operands })
  }
  const constant = (value) => {
    if (!pool.includes(value)) pool.push(value)
    add({ kind: 'constant' }, [pool.indexOf(value)])
  }
  for (const word of text.split(' ')) {
    if (WORDS[word]) add(WORDS[word], word === 'call' || word === 'jump' ? [1] : [])
    else if (/^\d+$/.test(word)) constant(Number(word))
    else if (word.startsWith("'")) constant(word)
    else {
      add(WORDS.scope, [])
      const named = word.startsWith('&')
      constant(named ? word.slice(1) : word)
      if (!named) add(WORDS.get, [])
    }
  }
  return { code: { instructions, indexAt: new Map(), length: instructions.at(-1).end }, pool }
}

const kindsOf = ({ instructions }) => instructions.map(({ operation }) => operation.kind)

function marked(text) {
  const { code, pool } = codeOf(text)
  const written = markUpdates(code, pool)
  let at = 0
  for (const { pc, end, operands } of written.instructions) {
    expect([pc, end]).toEqual([at, at + 1 + operands.length])
    at = end
  }
  expect(at).toBe(code.length)
  const updates = written.instructions.filter(({ operation }) => operation.update)
  if (updates.length === 0) expect(written.instructions).toEqual(code.instructions)
  return { count: updates.length, kinds: kindsOf(written) }
}

describe('an update has the read of its target before it', () => {
  test.each([
    ['x++ as a statement', 'x pop &x 1 x + set pop'],
    ['x-- as a statement', 'x pop &x 1 x - set pop'],
    ['f(x++)', '&t x set pop &x 1 x + set pop t call'],
    ['x-- in a for', '&t x set pop &x 1 x - set pop t jump'],
    ['o.n++', "o 'n' get pop o 'n' 1 o 'n' get + set pop"],
    ['f(o.n++)', "&t o 'n' get set pop o 'n' 1 o 'n' get + set pop t call"],
  ])('%s', (form, text) => {
    const { count, kinds } = marked(text)
    expect(count).toBe(1)
    // The 1 now stands right before the operator.
    expect(kinds[kinds.indexOf('binary') - 1]).toBe('constant')
  })
})

describe('anything else stays as it is', () => {
  test.each([
    ['++x or x = 1 + x', '&x 1 x + set pop'],
    ['--x or x = 1 - x', '&x 1 x - set pop'],
    ['x = x + 1', 'x pop &x x 1 + set pop'],
    ['x = 2 + x', 'x pop &x 2 x + set pop'],
    ['another variable read before', 'y pop &x 1 x + set pop'],
    ['another variable added', 'x pop &x 1 y + set pop'],
    ['a copy that is not read next', '&t x set pop &x 1 x - set pop y call'],
  ])('%s', (form, text) => {
    expect(marked(text).count).toBe(0)
  })
})

test('a discard that ends a function or stands before a jump shows the compiler', () => {
  const shows = (...texts) => discardsStatements(texts.map((text) => codeOf(text).code))
  expect(shows('x', 'x call pop')).toBe(true)
  expect(shows('x pop jump x')).toBe(true)
  expect(shows('x pop y call')).toBe(false)
})
