// The operators the frontend evaluates over primitive constants, and those a lowering writes.

/** What each arithmetic, bitwise and comparison operator gives for two primitives. */
export const BINARY = Object.freeze({
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '%': (a, b) => a % b,
  '**': (a, b) => a ** b,
  '&': (a, b) => a & b,
  '|': (a, b) => a | b,
  '^': (a, b) => a ^ b,
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '>>>': (a, b) => a >>> b,
  '<': (a, b) => a < b,
  '>': (a, b) => a > b,
  '<=': (a, b) => a <= b,
  '>=': (a, b) => a >= b,
  '==': (a, b) => a == b,
  '!=': (a, b) => a != b,
  '===': (a, b) => a === b,
  '!==': (a, b) => a !== b,
})

/** What each unary operator gives for a primitive. */
export const UNARY = Object.freeze({
  '-': (a) => -a,
  '+': (a) => +a,
  '!': (a) => !a,
  '~': (a) => ~a,
  void: () => undefined,
})

/** Whether each logical operator's value is its left one, given that value: its right side is not run. */
export const KEEPS_LEFT = Object.freeze({
  '&&': (left) => !left,
  '||': (left) => Boolean(left),
  '??': (left) => left !== null && left !== undefined,
})

/** The binary operators a program model holds: those of `BINARY`, and the two that read an object. */
export const MODEL_BINARY = new Set([
  ...Object.keys(BINARY),
  'in',
  'instanceof',
])

/** The unary operators a program model holds. */
export const MODEL_UNARY = new Set(['-', '+', '!', '~'])

/** Whether `value` is a primitive: an operator would run an object's conversions. */
export const primitive = (value) =>
  value === null || (typeof value !== 'object' && typeof value !== 'function')
