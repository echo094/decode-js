import { decline } from '../refusal/refusal.js'
import { Register } from './function-code.js'

// `for (k in o)` is compiled to a list of keys and a counting loop over it, both under names of the
// compiler's own. The loop is read as one unit: these instructions of it are the enumeration's, and
// what is left is the target of each key and the body.

const kinds = (instructions) => instructions.map((each) => each.operation.kind)
const same = (left, right) => left.join() === right.join()

const START = ['constant', 'scope', 'set-own']
const NAME = ['scope', 'constant', 'read']
const TEST = [...NAME, ...NAME, 'constant', 'read', 'binary', 'jump-if']
const KEY = [...NAME, ...NAME, 'read']
const UPDATE = ['scope', 'step']

/**
 * The `for...in` loops of a function, by the place of each instruction that is part of one:
 * `{ part, iterator, exit }`, `part` being `setup`, `next`, `key` or null for an instruction that
 * gives nothing of its own.
 */
export function findEnumerations({ instructions, indexAt }, control, pool) {
  const found = new Map()
  const mark = (run, part, more) =>
    run.forEach(({ pc }, index) =>
      found.set(pc, { ...more, part: index ? null : part }),
    )
  for (const [index, { pc, operation, operands }] of instructions.entries()) {
    if (operation.kind !== 'list-keys') continue
    const unread = () =>
      decline('unread-for-in', `The for...in at ${pc} has another shape`)
    const run = (from, shape) => {
      const part = instructions.slice(from, from + shape.length)
      return same(kinds(part), shape) ? part : unread()
    }
    const list = `${operation.prefix}${operands[0]}`
    const start = run(index + 1, START)
    const test = run(index + 1 + START.length, TEST)
    const counter = pool[start[2].operands[0]]
    const names = (part, first, second) =>
      pool[part[1].operands[0]] === first &&
      pool[part[4].operands[0]] === second
    const loop = control.loops.find((each) => each.pc === test.at(-1).pc)
    if (!loop || !names(test, counter, list)) return unread()
    const back = instructions.findIndex(({ end }) => end === loop.exit)
    const update = run(back - UPDATE.length, UPDATE)
    if (pool[update[1].operands[0]] !== counter) unread()
    // The first use of the list in the body is the key; what is before it is the target.
    const body = indexAt.get(loop.body)
    const at = instructions.findIndex(
      (each, i) =>
        i >= body &&
        each.operation.kind === 'constant' &&
        pool[each.operands[0]] === list,
    )
    const key = run(at - 1, KEY)
    if (!names(key, list, counter)) unread()
    const unit = {
      iterator: new Register({ role: `iterator ${pc}` }),
      key: new Register({ role: `key ${pc}` }),
      exit: loop.exit,
    }
    mark([instructions[index]], 'setup', unit)
    mark(start, null, unit)
    mark(test, 'next', unit)
    mark(key, 'key', unit)
    mark(update, null, unit)
  }
  return found
}

/** Lowers one instruction of a `for...in` unit. */
export function lowerEnumeration({ code }, { part, iterator, key, exit }) {
  if (part === 'setup') {
    const source = code.pop().register
    code.emit({ kind: 'for-in-setup', destination: iterator, source })
  } else if (part === 'next') {
    const target = code.labelAt(exit)
    code.emit({
      kind: 'for-in-next',
      destination: key,
      iterator,
      exit: target,
    })
    code.arrive(exit)
  } else if (part === 'key') code.pushValue({ kind: 'register', index: key })
}
