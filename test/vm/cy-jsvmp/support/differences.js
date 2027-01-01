// The programs in sources/ named differs-*: what the encoded program leaves in window.TEST_OUTPUT
// where it departs from its source (`encoded`), or what it throws (`thrown`), and the encoder
// behaviour behind it. `decoded` is what its decode leaves: 'source', 'encoded', or a value that takes
// one side in some places and the other elsewhere. Values are written as the behaviour runner projects
// them.
const missing = { type: 'undefined' }
const typeError = (message) => ({ type: 'error', name: 'TypeError', message })

export const differences = {
  'differs-arguments': {
    why: 'a null argument is not bound; a default parameter takes a stack value for a name',
    encoded: [missing, 4, 4],
    decoded: 'source',
  },
  'differs-captured-update': {
    why: '++ writes to the current scope, not to the scope that owns the name',
    encoded: [1, 1, 1],
    decoded: 'source',
  },
  'differs-continue-do-while': {
    why: 'continue in a do...while lands two words before the end of the body and repeats a call',
    thrown: typeError('a3.apply is not a function'),
    decoded: 'source',
  },
  'differs-continue-in-for': {
    why: 'continue in a for loop lands a fixed distance into the body, here inside an instruction',
    encoded: [0, 10, 1, 11, 'skip', missing, 12, 3, 13, 4, 14],
    decoded: 'source',
  },
  'differs-continue-label': {
    why: 'the label of a continue is ignored',
    encoded: [11, 13, 21, 23, 31, 33],
    decoded: 'encoded',
  },
  'differs-default-parameters': {
    why: 'a default parameter takes a stack value for a name, and the default always wins',
    encoded: [[1, 2, [2], missing], [0, 2, [2], missing], [1, 3, [2], missing], 4, 4],
    decoded: 'source',
  },
  'differs-do-while-exits': {
    why: 'break in a do...while goes to its test',
    encoded: 5,
    decoded: 'encoded',
  },
  'differs-evaluation-order': {
    why: 'arguments run before the callee; a compound assignment evaluates its target twice',
    encoded: [['argument', 'callee', 'argument', 'argument'], [6]],
    decoded: [['callee', 'argument', 'argument', 'argument'], [6]],
  },
  'differs-exits-through-finally': {
    why: 'a continue, break or return out of a try skips its finalizer',
    encoded: ['body1', 'finally1', 'body3', 'finally3', 'caught1', 'finally1', 'caught3', 'finally3', 'body1', 'finally1', 'body3', 'finally3', 'body5', 'finally5', 'neither', 'finally', 'try1', 'finally1', 'first', 'last', 'try2', 'finally2', 'later', 'last', 'try3', 'finally3', 'later', 'last', 'try1', 'finally1', 'first', 'last', 'end', 'one', 'two', 'end', 'left'],
    decoded: 'source',
  },
  'differs-finally': {
    why: 'a return skips the finalizer; try without catch loses the exception',
    encoded: ['throws'],
    decoded: 'source',
  },
  'differs-finally-exits': {
    why: 'a return, break or continue out of a try skips its finalizer and ends the loop around it',
    encoded: [
      ['in', 'out', 'caught 1'],
      [1, 'between', 2, 'i0', 'f0', 'a0', 'g0', 'g1', 'g2'],
    ],
    decoded: 'source',
  },
  'differs-implicit-returns': {
    why: 'a function without a returned value returns what its last statement left on the stack',
    encoded: [
      [2, 3, 0, 2, 2, 4, 7, 9],
      [11, 12, 0, 14, 15, 16, 17],
      true,
      [2, 4, 6],
      [1, 1, 'stop', 'end', 'stop', 'x', 'end', 'stop', 'x', 'u', 'v', 'w', 'loops', 'one', 'other', 'y', 'caught'],
    ],
    decoded: 'source',
  },
  'differs-literals': {
    why: 'a computed name is used as the key; a hole becomes null and a BigInt its digits',
    encoded: [['c_f_0'], true, null, 'string'],
    decoded: 'encoded',
  },
  'differs-loop-closures': {
    why: 'let in a loop has one variable for all passes',
    encoded: [3, 3],
    decoded: 'encoded',
  },
  'differs-missing-names': {
    why: 'an undeclared name and a read from null give undefined',
    encoded: [missing, missing],
    decoded: 'source',
  },
  'differs-missing-return': {
    why: 'a function without a returned value returns what its last statement left on the stack',
    encoded: [7, 7],
    decoded: 'encoded',
  },
  'differs-mixed-steps': {
    why: '++x leaves no value',
    thrown: typeError("Cannot read properties of undefined (reading 'variablePool')"),
    decoded: ['a11', '1', ['a1', 2], 4, 'a11', 4, 'a11', 4, ['a1', 2]],
  },
  'differs-operators': {
    why: '** swaps its operands, unary + does nothing, JSON writes Infinity as null',
    encoded: [9, '5', 6, null],
    decoded: [8, '5', 6, null],
  },
  'differs-overridden-exits': {
    why: 'a return or break out of a try skips its finalizer, which would override it',
    encoded: ['body', 1, 1, 2, 1, 'after', 'e', 'body'],
    decoded: 'source',
  },
  'differs-postfix-in-expression': {
    why: 'x++ inside an expression discards the operand evaluated before it',
    thrown: typeError('a2.push is not a function'),
    decoded: 'source',
  },
  'differs-postfix-places': {
    why: 'x++ inside an expression discards the operand evaluated before it',
    thrown: typeError("Cannot read properties of undefined (reading 'push')"),
    decoded: 'source',
  },
  'differs-prefix-value': {
    why: '++x leaves no value',
    encoded: [missing, 6],
    decoded: 'source',
  },
  'differs-root-function-this': {
    why: 'a function expression of the root scope is a property of window and is called as its method',
    encoded: missing,
    decoded: 'source',
  },
  'differs-shared-calls': {
    why: 'calls of a cbb_ function share one scope',
    encoded: 0,
    decoded: 'source',
  },
  'differs-shared-closures': {
    why: 'a closure of a cbb_ function that has returned looks its code up in the scope of the caller',
    thrown: typeError("Cannot read properties of undefined (reading 'variablePool')"),
    decoded: 'source',
  },
  'differs-shared-ending': {
    why: 'a cbb_ function without a return runs on into the next one',
    thrown: typeError("Cannot read properties of undefined (reading 'variablePool')"),
    decoded: 'source',
  },
  'differs-shared-nested': {
    why: 'a cbb_ function inside another starts at the wrong place; its decode is refused',
    encoded: 5,
  },
  'differs-shared-parameters': {
    why: 'a cbb_ function takes the last arguments, and a default always wins',
    encoded: [
      [2, 5],
      [2, 3],
    ],
    decoded: 'source',
  },
  'differs-shared-tasks': {
    why: 'cbb_prg runs its calls as interleaved tasks, whatever function has the name',
    encoded: [7, 8, 'a0', 'a1', 'yes', 'started'],
    decoded: 'source',
  },
  'differs-switch-matching': {
    why: 'switch compares with ==, and a default hides the cases after it',
    encoded: ['number', 'default'],
    decoded: 'source',
  },
  'differs-switch-order': {
    why: 'switch computes every test first, and a default hides the cases after it',
    encoded: [[2, 1, 2, 3, 'b'], '1d2', 'd2', 'd2', 'd2'],
    decoded: 'source',
  },
  'differs-this': {
    why: 'an arrow function has its own this; new ignores a returned object',
    encoded: [true, missing, missing, 105],
    decoded: [true, missing, true, 105],
  },
}
