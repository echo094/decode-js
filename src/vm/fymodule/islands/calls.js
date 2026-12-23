import * as t from '@babel/types'
import { constant, refuse } from './values.js'
import { primitive } from '../syntax/operators.js'

// The calls and constructions an island handler makes, read for the evaluator: a helper does what
// the prelude proved (a bound push, pop, splice, call or apply, the scope copy, the unbound-name
// throw, a record constructor); `String.fromCharCode` applied to blob words folds to the string,
// `Number` and the bound `toFixed` of constants to theirs;
// the closure maker, a local function called with `this`, runs in place and makes a closure.

const unwrap = (node) => (t.isAssignmentExpression(node) ? node.right : node)

function argumentsOf(evaluator, node) {
  return node.arguments.map((a) =>
    t.isSpreadElement(a)
      ? refuse('a spread argument')
      : evaluator.expression(a),
  )
}

function pushEffect(evaluator, effect, what) {
  const value = evaluator.next(what)
  evaluator.effects.push({ ...effect, result: value })
  return value
}

// A bound built-in method helper, called with its receiver first. Its effects carry the helper's
// own name, so the lowering can call the binding the prelude captured.
function helperCall(evaluator, meaning, args, helper) {
  const [first, second, third] = args
  switch (meaning.kind) {
    case 'push':
      return pushEffect(
        evaluator,
        { op: 'push', stack: first, value: second, helper },
        'push',
      )
    case 'pop':
      return pushEffect(evaluator, { op: 'pop', stack: first, helper }, 'pop')
    case 'splice':
      return pushEffect(
        evaluator,
        { op: 'splice', stack: first, from: second, helper },
        'splice',
      )
    case 'copy':
      return pushEffect(
        evaluator,
        { op: 'copy', target: first, source: second },
        'copy',
      )
    case 'unbound':
      evaluator.effects.push({ op: 'unbound', name: first })
      return constant(undefined)
    case 'call':
      if (first?.k === 'fn')
        return runMaker(evaluator, first.node, args.slice(2))
      return pushEffect(
        evaluator,
        {
          op: 'call',
          callee: first,
          receiver: second,
          args: args.slice(2),
          helper,
        },
        'call',
      )
    case 'apply':
      if (first?.k === 'helper' && first.meaning.name === 'String.fromCharCode')
        if (third?.k === 'words')
          return constant(String.fromCharCode(...third.words))
      return pushEffect(
        evaluator,
        { op: 'call', callee: first, receiver: second, spread: third, helper },
        'call',
      )
    default:
      return null
  }
}

/** A call expression's value; its effects go to `evaluator`. */
export function evaluateCall(evaluator, node) {
  if (t.isMemberExpression(node.callee)) {
    const { object, key } = evaluator.place(node.callee)
    const method = evaluator.next('read')
    evaluator.effects.push({ op: 'read', object, key, result: method })
    const args = argumentsOf(evaluator, node)
    return pushEffect(
      evaluator,
      { op: 'call', callee: method, receiver: object, args },
      'call',
    )
  }
  const callee = evaluator.expression(node.callee)
  const args = argumentsOf(evaluator, node)
  if (callee.k === 'helper') {
    const value =
      callee.meaning.kind === 'view-get'
        ? viewGet(evaluator, callee, args)
        : (numberOf(callee.meaning, args) ??
          helperCall(evaluator, callee.meaning, args, callee.name))
    if (value) return value
  }
  if (callee.k === 'fn') refuse('a local function called directly')
  return pushEffect(
    evaluator,
    { op: 'call', callee, receiver: null, args },
    'call',
  )
}

/** A `new` expression's value: a record, blob words, or a construction effect. */
export function evaluateConstruct(evaluator, node) {
  const callee = evaluator.expression(node.callee)
  const args = argumentsOf(evaluator, node)
  const meaning = callee.k === 'helper' ? callee.meaning : null
  if (meaning?.kind === 'record')
    return pushEffect(
      evaluator,
      { op: 'record', fields: meaning.fields, args, name: callee.name },
      'record',
    )
  if (meaning?.kind === 'builtin' && meaning.name === 'Uint16Array') {
    const words = blobWords(evaluator, args)
    if (words) return words
  }
  return pushEffect(evaluator, { op: 'construct', callee, args }, 'new')
}

// `Number(x)` and the bound `toFixed(x, digits)` on constants, computed by the decoder, else null:
// an interpreter loads a decimal as a Float32 rounded to its digits, `Number(toFixed(x, digits))`.
function numberOf(meaning, args) {
  if (args.some((a) => a.k !== 'const')) return null
  const [x, digits] = args.map((a) => a.v)
  if (meaning.kind === 'builtin' && meaning.name === 'Number')
    return args.length === 1 && primitive(x) ? constant(Number(x)) : null
  if (meaning.kind !== 'to-fixed' || args.length !== 2) return null
  // Any other receiver or digit count throws, or converts its operand.
  const defined =
    typeof x === 'number' &&
    Number.isInteger(digits) &&
    digits >= 0 &&
    digits <= 100
  return defined ? constant(x.toFixed(digits)) : null
}

// A bound DataView getter on a blob's view with constant offset and endianness folds to the number
// it reads; any other is a call of the helper.
function viewGet(evaluator, callee, [view, offset, littleEndian, ...rest]) {
  const words = view?.k === 'own' && evaluator.context.views.get(view.name)
  const known = offset?.k === 'const' && littleEndian?.k === 'const'
  if (words && known && !rest.length)
    return constant(
      viewRead(words, callee.meaning.type, offset.v, littleEndian.v),
    )
  const args = [view, offset, littleEndian, ...rest].filter(
    (a) => a !== undefined,
  )
  return pushEffect(
    evaluator,
    { op: 'call', callee, receiver: null, args },
    'call',
  )
}

// A DataView read of a blob's words, computed by the decoder: `get<type>(offset, littleEndian)`.
function viewRead(words, type, offset, littleEndian) {
  const view = new DataView(Uint16Array.from(words).buffer)
  if (offset < 0 || offset >= view.byteLength)
    refuse('a view read out of its blob')
  return view[`get${type}`](offset, Boolean(littleEndian))
}

// `new Uint16Array(<blob>.buffer, offset, length)` with constant offset and length: the words.
function blobWords(evaluator, [buffer, offset, length, ...rest]) {
  if (rest.length || buffer?.k !== 'buffer') return null
  if (offset?.k !== 'const' || length?.k !== 'const') return null
  const blob = evaluator.context.blobs.get(buffer.of)
  const start = offset.v / 2
  if (!Number.isInteger(start) || start + length.v > blob.length)
    refuse('a blob read out of its words')
  return Object.freeze({
    k: 'words',
    words: blob.slice(start, start + length.v),
  })
}

// The closure maker, run in place: its parameters bound to the call's arguments, its own names
// local; the statement storing a closure body into a register makes a closure.
function runMaker(evaluator, maker, args) {
  const own = new Set(maker.params.map((p) => p.name))
  for (const s of maker.body.body)
    if (t.isVariableDeclaration(s))
      for (const d of s.declarations) own.add(d.id.name)
  const values = new Map()
  maker.params.forEach((p, k) =>
    values.set(p.name, args[k] ?? constant(undefined)),
  )
  evaluator.frames.push({ declared: own, values })
  for (const s of maker.body.body) {
    const store = t.isExpressionStatement(s) && s.expression
    // A function stored from the maker is the closure body; its entry proves it re-enters.
    if (t.isAssignmentExpression(store) && t.isFunctionExpression(store.right))
      makeClosure(evaluator, store)
    else evaluator.statement(s)
  }
  evaluator.frames.pop()
  return constant(undefined)
}

function makeClosure(evaluator, store) {
  if (!t.isMemberExpression(store.left)) refuse('a closure stored in a name')
  const { object, key } = evaluator.place(store.left)
  if (object.k !== 'own' || object.role !== 'registers' || key.k !== 'const')
    refuse('a closure stored outside the registers')
  const entry = closureEntry(evaluator, store.right)
  evaluator.effects.push({ op: 'closure', register: key.v, entry })
}

// The PC the closure body re-enters at: the argument after `this` in its run call, evaluated in
// the maker's frame.
function closureEntry(evaluator, closure) {
  let argument = null
  t.traverseFast(closure.body, (m) => {
    if (
      argument ||
      !t.isCallExpression(m) ||
      !t.isThisExpression(m.arguments[1])
    )
      return
    if (
      !t.isIdentifier(unwrap(m.arguments[0]), {
        name: evaluator.context.interpreterName,
      })
    )
      return
    argument = unwrap(m.arguments[2])
  })
  if (!argument) refuse('a closure that never re-enters')
  const before = evaluator.effects.length
  const entry = evaluator.expression(argument)
  if (evaluator.effects.length !== before || entry.k !== 'const')
    refuse('a closure entry that is not a constant')
  return entry.v
}
