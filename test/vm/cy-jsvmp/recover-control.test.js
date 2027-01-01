// Reading the code as instructions and giving each jump its role: on every program of the corpus,
// against the statements of its source, and on short pieces of code written by hand.
import { beforeAll, describe, expect, test } from 'vitest'
import traverse from '@babel/traverse'
import { findInterpreter } from '../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readContainer } from '../../../src/vm/cy-jsvmp/source/read-container.js'
import { readHandlers } from '../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { readCode } from '../../../src/vm/cy-jsvmp/code/read-code.js'
import { restoreSharedCalls } from '../../../src/vm/cy-jsvmp/code/restore-shared-calls.js'
import { recoverControl } from '../../../src/vm/cy-jsvmp/code/recover-control.js'
import { encodedCell, makeCell, sourceNames } from './support/cells.js'
import { parseScript } from './support/variants.js'

// Refused: one cbb_ function inside another.
const refused = new Set(['differs-shared-nested'])
const programs = sourceNames.filter((name) => !refused.has(name))

async function readProgram(name) {
  const cell = makeCell(name, 'main_pro')
  const interpreter = findInterpreter(parseScript(await encodedCell(cell)))
  const { pool, functions } = readContainer(interpreter)
  const operations = readHandlers(interpreter)
  return [...functions.values()].map((fn) => {
    const raw = readCode(fn, operations)
    const code = restoreSharedCalls(raw, fn, pool, operations)
    return { fn, raw, code, control: recoverControl(code, pool) }
  })
}

const count = (values) => {
  const counts = {}
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

// What the source's statements must leave, by the encoder's lowering. A `break` that is neither at
// a loop's exit nor at a switch's end is a jump to its place, so the two are counted together.
function sourceRoles(source) {
  const roles = []
  const statements = []
  traverse(parseScript(source), {
    'IfStatement|ConditionalExpression': () => {
      roles.push('if', 'if-skip')
    },
    'WhileStatement|ForStatement|ForInStatement|ForOfStatement': () => {
      roles.push('loop-test', 'back-edge')
      statements.push('while')
    },
    DoWhileStatement: () => {
      roles.push('do-while')
      statements.push('do-while')
    },
    LogicalExpression({ node }) {
      if (node.operator !== '??') roles.push('logical')
    },
    BreakStatement: () => {
      roles.push('break or jump')
    },
    ContinueStatement: () => {
      roles.push('continue')
    },
    SwitchStatement: () => {
      statements.push('switch')
    },
    TryStatement: () => {
      statements.push('try')
    },
  })
  return { roles: count(roles), statements: count(statements) }
}

describe.concurrent('every program of the corpus', () => {
  for (const name of programs)
    test(name, async () => {
      const read = await readProgram(name)
      const written = sourceRoles(makeCell(name, 'main_pro').source)
      const roles = read.flatMap(({ control }) =>
        [...control.jumps.values()].map(({ role }) =>
          role === 'break' || role === 'jump' ? 'break or jump' : role,
        ),
      )
      expect(count(roles)).toEqual(written.roles)
      const statements = read.flatMap(({ control }) => [
        ...control.loops.map(({ kind }) => kind),
        ...control.switches.map(() => 'switch'),
        ...control.tries.map(() => 'try'),
      ])
      expect(count(statements)).toEqual(written.statements)
      for (const { fn, raw } of read) {
        const { instructions } = raw
        const numbers = instructions.flatMap(({ pc, operands }) => [
          fn.code[pc],
          ...operands,
        ])
        expect(numbers).toEqual(fn.code)
      }
    })
})

// The jumps of a program's one function, as [role, target] in order of place.
const jumpsOf = async (name) => {
  const [{ code, control }] = await readProgram(name)
  const jumps = [...control.jumps].sort(([a], [b]) => a - b)
  return { code, control, jumps: jumps.map(([, jump]) => jump) }
}

describe('a continue the compiler misplaced', () => {
  test('in a for it goes to the update', async () => {
    const { control, jumps, code } = await jumpsOf('differs-continue-in-for')
    const [loop] = control.loops
    const { target } = jumps.find(({ role }) => role === 'continue')
    // `i++`: from the update to the back edge, i is stepped and nothing is called.
    const update = code.instructions.slice(
      code.indexAt.get(target),
      code.indexAt.get(loop.exit - 2),
    )
    const kinds = update.map(({ operation }) => operation.kind)
    expect(kinds).toContain('set-own')
    expect(kinds).not.toContain('call')
  })
  test('in a do...while it goes to the test', async () => {
    const { control, jumps, code } = await jumpsOf('differs-continue-do-while')
    const [loop] = control.loops
    const { target } = jumps.find(({ role }) => role === 'continue')
    const kinds = code.instructions
      .slice(code.indexAt.get(target), code.indexAt.get(loop.pc))
      .map(({ operation }) => operation.kind)
    expect(kinds).toEqual(['scope', 'constant', 'read', 'constant', 'binary'])
  })
})

test('a labeled break that a misplaced continue could be', async () => {
  const { control, jumps, code } = await jumpsOf('labeled-break-in-loop')
  const [first, second] = jumps.filter(({ role }) => role === 'jump')
  const [forLoop, doLoop] = control.loops
  // Both readings must be possible, or the program tests nothing: the place a `continue` would mean
  // is the update, after the last call of the body, and the test.
  const kindAt = (pc) => code.instructions[code.indexAt.get(pc)]?.operation.kind
  const update = forLoop.exit - 2 - (first.target - forLoop.body - 3)
  expect(kindAt(update)).toBe('scope')
  expect(code.instructions[code.indexAt.get(update) - 1].operation.kind).toBe(
    'call',
  )
  expect(doLoop.pc - (second.target + 2)).toBe(7)
  expect(kindAt(second.target)).toBe('constant')
})

describe('code written by hand', () => {
  let operations
  beforeAll(async () => {
    const encoded = await encodedCell(makeCell('functions', 'main_pro'))
    operations = readHandlers(findInterpreter(parseScript(encoded)))
  })
  // Pool: a name, 1, a switch's lengths and values that are no length.
  const pool = ['x', 1, 0, 2, 4, -2, 99]
  const X = [23, 10, 0, 181]
  const STEP_X = [...X, 10, 1, 20, 23, 22, 0]
  const read = (...parts) => {
    const code = readCode({ key: 'f', code: parts.flat() }, operations)
    return recoverControl(code, pool)
  }
  const refusal = (...parts) => {
    try {
      read(...parts)
    } catch (error) {
      return error.code
    }
    return 'accepted'
  }
  const roleAt = (control, pc) => control.jumps.get(pc)

  test('numbers', () => {
    expect(refusal(47, -1)).toBe('accepted')
    expect(refusal(47, 77777)).toBe('unknown-operation')
    expect(refusal(47, -2)).toBe('unknown-operation')
    expect(refusal(47, 10)).toBe('unknown-operation')
    const unread = new Map(operations).set(-1, null)
    expect(() => readCode({ key: 'f', code: [-1] }, unread)).toThrow('uses')
  })

  // `while (x) BODY`, with the body from 6.
  const loop = (...body) => {
    const numbers = body.flat()
    const { length } = numbers
    return [...X, 25, length + 2, ...numbers, 190, -(length + 8)]
  }
  test('the exits of a while', () => {
    const control = read(loop(190, 6, 190, 2, 47, 47))
    expect(roleAt(control, 6)).toEqual({ role: 'break', target: 14 })
    expect(roleAt(control, 8)).toEqual({ role: 'continue', target: 12 })
    expect(roleAt(control, 12)).toEqual({ role: 'back-edge', target: 0 })
  })
  test('a place in a loop where a for...in counter would be', () => {
    const control = read(loop(190, 0, 47, 47, 47))
    expect(roleAt(control, 6)).toEqual({ role: 'jump', target: 8 })
  })
  test('a for without an update', () => {
    // len(u) is 0, so the jump leads to body + 3, inside the constant.
    const control = read(loop(190, 1, 10, 1, 47))
    expect(roleAt(control, 6)).toEqual({ role: 'continue', target: 11 })
  })
  test('a do...while whose body is as short as its misplaced continue', () => {
    // do { continue; 1; this } while (x), the jump leading into the constant at 2.
    const control = read(190, 1, 10, 1, 47, X, 192, -11)
    expect(roleAt(control, 0)).toEqual({ role: 'continue', target: 5 })
  })
  test('a continue that leads backward', () => {
    // The body is `x; x; x; x; continue` and the update `x++`: from 6 the jump leads to 19.
    const control = read(loop(X, X, X, X, 190, -5, STEP_X))
    expect(roleAt(control, 22)).toEqual({ role: 'continue', target: 24 })
  })
  test('what a continue is said to mean must be one expression', () => {
    // The same lengths, with two values where the update would be, and with none.
    const two = [...X, ...X, 47, 47]
    expect(refusal(loop(X, X, X, X, 190, -5, two))).toBe('unplaced-jump')
    const none = [...X, 1810, ...X, 1810]
    expect(refusal(loop(X, X, X, X, 190, -5, none))).toBe('unplaced-jump')
  })
  test('the update must be an expression on every path', () => {
    const body = [X, X, X, X, 190, -5]
    // `x && x`, and the same with the jump of && leading past the update.
    expect(refusal(loop(...body, X, 51, 4, X))).toBe('accepted')
    expect(refusal(loop(...body, X, 51, 6, X))).toBe('unplaced-jump')
    // An `if` with a statement in one arm.
    const arm = [...X, 192, 3, 47, 190, 1, 200]
    expect(refusal(loop(...body, arm))).toBe('unplaced-jump')
  })
  test('a jump to a return', () => {
    // A labeled `break` before `return`.
    expect(roleAt(read(190, 0, -1), 0)).toEqual({ role: 'jump', target: 2 })
    // `for (; x; ) { continue; this; return x }`: from 6 the jump leads to 9, the `return`.
    expect(roleAt(read(loop(190, 1, 47, -1)), 6)).toEqual({
      role: 'continue',
      target: 10,
    })
  })
  test('jumps no statement makes', () => {
    expect(refusal(190, 1, 10, 1)).toBe('unplaced-jump')
    expect(refusal(47, 190, -3)).toBe('unplaced-jump')
    expect(refusal(47, 190, 9)).toBe('unplaced-jump')
    // Into an expression: the place needs a value from before it.
    expect(refusal(190, 1, 47, 60)).toBe('unplaced-jump')
    expect(refusal(47, 51, 1, 10, 1)).toBe('unplaced-jump')
    expect(refusal(190, 1, 47, 47, 150, 1)).toBe('unplaced-jump')
    expect(refusal(190, 1, 47, 10, 1, 10, 2, 48, 1)).toBe('unplaced-jump')
    // `x && 1` is one value and `x++` counts as one; `y = x + 1` leaves none.
    expect(refusal(190, 0, X, 51, 2, 10, 1, 60)).toBe('accepted')
    expect(refusal(190, 0, STEP_X, 1810)).toBe('accepted')
    const other = [...STEP_X.slice(0, -1), 6]
    expect(refusal(190, 0, other, 1810)).toBe('unplaced-jump')
    // A loop that leads forward, one without a back edge,
    // and an `if` without the end of its else arm.
    expect(refusal(X, 25, 2, 190, 0)).toBe('unplaced-jump')
    expect(refusal(X, 25, 2, 47, 47)).toBe('unplaced-jump')
    expect(refusal(X, 192, 2, 47, 47, 47)).toBe('unplaced-jump')
  })
  test('a value on only one of two paths does not count', () => {
    // 190 leads before `x ? 1 : 1`, whose value `!` takes: one value on each arm.
    const choice = [...X, 192, 4, 10, 1, 190, 2, 10, 1, 60]
    expect(roleAt(read(190, 0, choice), 0).role).toBe('jump')
    // Without a value on the second arm `!` takes an earlier one.
    const lacking = [...X, 192, 4, 10, 1, 190, 1, 194, 60]
    expect(refusal(190, 0, lacking)).toBe('unplaced-jump')
  })

  test('a switch', () => {
    // switch (x) { case 1: this; this; default: this; this }
    const head = [...X, 10, 1, 10, 1]
    const tail = [48, 2, 47, 47]
    expect(read(head, 10, 2, 10, 3, tail).switches).toEqual([
      { pc: 12, starts: [14, 16], exit: 16 },
    ])
    expect(refusal(head, 10, 5, 10, 3, tail)).toBe('unread-switch')
    expect(refusal(head, 10, 2, 10, 6, tail)).toBe('unread-switch')
    expect(refusal(head, 10, 4, 10, 3, tail)).toBe('unread-switch')
    expect(refusal(head, 10, 0, 10, 3, tail)).toBe('unread-switch')
    expect(refusal(head, 47, 10, 3, tail)).toBe('unread-switch')
    expect(refusal(head, 10, 4, 10, 3, tail, 47, 47)).toBe('unread-switch')
    // A jump over the whole switch is no `break` of it.
    const over = read(190, 16, head, 10, 2, 10, 3, tail)
    expect(roleAt(over, 0)).toEqual({ role: 'jump', target: 18 })
    expect(refusal(48, 2, 47, 47)).toBe('unread-switch')
  })

  test('a try', () => {
    const start = [195, 2, 4, 2]
    const handler = [47, 47, 47, 200]
    expect(read(start, 47, 200, handler, 47, 200).tries).toEqual([
      {
        pc: 0,
        block: { start: 4, end: 6 },
        handler: { start: 6, end: 10 },
        finalizer: { start: 10, end: 12 },
        exit: 12,
      },
    ])
    const [{ handler: none, finalizer }] = read(
      195,
      2,
      1,
      1,
      47,
      200,
      200,
      200,
    ).tries
    expect([none, finalizer]).toEqual([null, null])
    expect(refusal(195, 1, 1, 1, 47, 200, 200)).toBe('unread-try')
    expect(refusal(195, 1, 1, 0, 200, 200)).toBe('unread-try')
  })
})
