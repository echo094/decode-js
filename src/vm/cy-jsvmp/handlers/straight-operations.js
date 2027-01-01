// The operation a handler's effects make it, for the handlers that run straight through. Each entry
// is the exact effect list of one operation, written in evaluate-handler.js's terms.

const pop = (n) => ['pop', n]
const operand = (n) => ['operand', n]
const pooled = (n) => ['pool', operand(n)]
const push = (value) => ['push', value]
const jump = ['jump', operand(0)]
const not = (value) => ['unary', '!', value]
const step = (by) => [
  'set',
  pop(0),
  pooled(0),
  ['binary', by, ['get', pop(0), pooled(0)], ['literal', 1]],
]

const BINARY =
  '+ - / % << >> >>> & | ^ < <= > >= == != === !== in instanceof'.split(' ')
// The operators whose handler may also compute with the operands the other way round, each with the
// operator that does. A minifier writes `b >= a` as `a <= b`, and `a = b & a` as `a &= b`.
const SWAPPED = Object.entries({
  '*': '*',
  '**': '**',
  '&': '&',
  '|': '|',
  '^': '^',
  '<': '>',
  '>': '<',
  '<=': '>=',
  '>=': '<=',
})
const UNARY = ['~', '-', '!', 'typeof', 'void']

const ROWS = [
  [{ kind: 'constant' }, [push(pooled(0))]],
  [{ kind: 'integer' }, [push(operand(0))]],
  [{ kind: 'scope' }, [['receiver', ['scope']], push(['scope'])]],
  [{ kind: 'this' }, [push(['self'])]],
  [{ kind: 'object' }, [push(['object'])]],
  [{ kind: 'array' }, [push(['array'])]],
  [
    { kind: 'regexp' },
    [push(['new', ['global', 'RegExp'], pooled(0), pooled(1)])],
  ],
  [{ kind: 'discard' }, []],
  [
    { kind: 'read' },
    [
      ['receiver', pop(1)],
      push([
        'attempt',
        ['get', pop(1), pop(0)],
        ['get', ['global', 'window'], pop(0)],
      ]),
    ],
  ],
  [{ kind: 'set-own' }, [['set', pop(0), pooled(0), pop(1)]]],
  [{ kind: 'step', operator: '+' }, [step('+')]],
  [{ kind: 'step', operator: '-' }, [step('-')]],
  [{ kind: 'append' }, [['append', pop(1), pop(0)], push(pop(1))]],
  [{ kind: 'delete' }, [push(['delete', pop(1), pop(0)])]],
  [{ kind: 'jump' }, [jump]],
  [{ kind: 'jump-if', when: true }, [['if', pop(0), [jump], []]]],
  [{ kind: 'jump-if', when: false }, [['if', not(pop(0)), [jump], []]]],
  [
    { kind: 'jump-keeping', when: true },
    [['if', pop(0), [jump, push(pop(0))], []]],
  ],
  [
    { kind: 'jump-keeping', when: false },
    [['if', not(pop(0)), [jump, push(pop(0))], []]],
  ],
  [{ kind: 'throw' }, [['throw', pop(0)]]],
  [{ kind: 'debugger' }, [['debugger']]],
  [{ kind: 'end-range' }, [['return']]],
  ...[...BINARY, '*', '**'].map((operator) => [
    { kind: 'binary', operator },
    [push(['binary', operator, pop(1), pop(0)])],
  ]),
  ...SWAPPED.map(([written, operator]) => [
    { kind: 'binary', operator },
    [push(['binary', written, pop(0), pop(1)])],
  ]),
  ...UNARY.map((operator) => [
    { kind: 'unary', operator },
    [push(['unary', operator, pop(0)])],
  ]),
]

const BY_EFFECTS = new Map(
  ROWS.map(([operation, effects]) => [JSON.stringify(effects), operation]),
)

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// A write to `target[key]` that follows the scope chain when the target is a scope: a test of the
// target, then the chain write on one side and the plain write on the other.
function readAssignment([test, after, ...rest]) {
  if (test?.[0] !== 'if' || rest.length > 0) return null
  const [, condition, [chain, ...more], [plain, ...others]] = test
  if (chain?.[0] !== 'chain-set' || plain?.[0] !== 'set') return null
  if (more.length + others.length > 0) return null
  const [, target, key, value] = chain
  if (!same([target, key], plain.slice(1, 3))) return null
  if (condition[2]?.[0] !== 'get' || !same(condition[2][1], target)) return null
  if (value[0] === 'register' && !after)
    return same([target, key], [pop(1), pop(0)])
      ? { kind: 'assign-caught', register: value[1] }
      : null
  return storeOf([target, key, value, plain[3]], after)
}

// What a store on the chain is by the order its parts are popped in, and by what it pushes after it.
function storeOf(parts, after) {
  // A parameter of a function in the shared array: the argument is there before the name.
  if (!after && same(parts, [pop(1), pop(0), pop(2), pop(2)]))
    return { kind: 'take-parameter' }
  if (!same(parts, [pop(2), pop(1), pop(0), pop(0)])) return null
  if (!after) return { kind: 'assign', leaves: null }
  if (same(after, push(pop(0)))) return { kind: 'assign', leaves: 'value' }
  if (same(after, push(pop(2)))) return { kind: 'assign', leaves: 'object' }
  return null
}

/** The operation of an effect list, or null. */
export function straightOperation({ effects, pops }) {
  if (effects.length === 0 && pops !== 1) return null
  // `void a` is `undefined` whatever a is, and a minifier writes that.
  if (pops === 1 && same(effects, [push(['undefined'])]))
    return { kind: 'unary', operator: 'void' }
  return BY_EFFECTS.get(JSON.stringify(effects)) ?? readAssignment(effects)
}
