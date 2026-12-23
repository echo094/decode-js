import { BINARY, UNARY, primitive } from '../syntax/operators.js'

// The symbolic values an island's evaluated handlers compute: what a register, an owner name or a
// temporary holds while one instruction runs. Each value is a frozen record `{ k, … }`.

/** The error a handler the evaluator cannot read throws; `message` names the construct. */
export class HandlerRefusal extends Error {}

export function refuse(why) {
  throw new HandlerRefusal(why)
}

/** The fields of an effect that hold nested effect lists. */
export const NESTED = Object.freeze(['then', 'else', 'body', 'finally'])

export const constant = (v) => Object.freeze({ k: 'const', v })

/** `a o b`, folded when both are primitive constants and the operator is arithmetic. */
export function binary(o, a, b) {
  if (
    a.k === 'const' &&
    b.k === 'const' &&
    Object.hasOwn(BINARY, o) &&
    primitive(a.v) &&
    primitive(b.v)
  )
    return constant(BINARY[o](a.v, b.v))
  return Object.freeze({ k: 'op', o, a, b })
}

/**
 * `o a`, folded on a primitive constant. `~(~y & ~y)` with `y` an `&` is `y`: an interpreter's
 * AND handler spelled so would otherwise write every AND of its island in that spelling.
 */
export function unary(o, a) {
  if (a.k === 'const' && Object.hasOwn(UNARY, o) && primitive(a.v))
    return constant(UNARY[o](a.v))
  if (o === '~' && complementOfAnd(a)) return a.a.a
  return Object.freeze({ k: 'un', o, a })
}

// `~y & ~y` with `y` an `&`, whose result (an int32, or a BigInt) `~(~y & ~y)` gives back.
const complementOfAnd = (a) =>
  a.k === 'op' &&
  a.o === '&' &&
  a.a.k === 'un' &&
  a.a.o === '~' &&
  a.a.a.k === 'op' &&
  a.a.a.o === '&' &&
  sameValue(a.a, a.b)

/** A value only known as the result of effect number `id`. */
export const result = (id, what) => Object.freeze({ k: 'val', id, what })

/** `test ? a : b` where `test` is known only at run time. */
export const choice = (test, a, b) => Object.freeze({ k: 'cond', test, a, b })

/** Whether two values are the same expression. */
export function sameValue(a, b) {
  return a === b || (a && b && show(a) === show(b))
}

/** A short text of a value, for diagnostics and for comparing values. */
export function show(s) {
  if (!s) return '?'
  switch (s.k) {
    case 'const':
      return s.v === undefined ? 'undefined' : JSON.stringify(s.v)
    case 'op':
      return `(${show(s.a)} ${s.o} ${show(s.b)})`
    case 'un':
      return `${s.o}${show(s.a)}`
    case 'reg':
      return `R${s.i}`
    case 'own':
      return `own:${s.name}`
    case 'host':
      return s.name
    case 'helper':
      return `<${s.meaning.kind}${s.meaning.name ? ' ' + s.meaning.name : ''}>`
    case 'len':
      return `own:${s.of}.length`
    case 'val':
      return `#${s.id}`
    case 'cond':
      return `(${show(s.test)} ? ${show(s.a)} : ${show(s.b)})`
    case 'words':
      return `words[${s.words.length}]`
    case 'buffer':
      return `own:${s.of}.buffer`
    default:
      return s.k
  }
}
