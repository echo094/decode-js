import * as t from '@babel/types'
import { generate } from '@babel/generator'
import { hostOccurrences } from '../host-names/host-names.js'
import { isWrite } from '../host-names/writes.js'
import { contains } from '../syntax/walks.js'

// The top-level prelude of a fymodule program: the statements its outer function runs before any
// program code, read for the helpers the islands call. A helper's meaning is proved from what
// sets it: a built-in read off a free global name, a method bound by `call.bind`, or a function
// declaration whose whole body is one of the known shapes; and nothing writes the name again.

// The global-object names a `typeof` chain may assign.
const GLOBAL_OBJECT_NAMES = new Set(['globalThis', 'global', 'self', 'window'])

// Function declarations by their whole body, parameters renamed `p0`, `p1`, …
const FUNCTION_SHAPES = Object.freeze({
  'function f(p0, p1) { for (var p2 in p1) p0[p2] = p1[p2]; return p0; }': {
    kind: 'copy',
  },
  'function f(p0) { throw new ReferenceError(p0 + " is not defined"); }': {
    kind: 'unbound',
  },
  'function f(p0) { return p0.call.bind(p0); }': { kind: 'binder' },
})

// The meaning of a bound built-in method, by the method's name.
const BOUND_METHODS = Object.freeze({
  'Function.prototype.call': 'call',
  'Function.prototype.apply': 'apply',
  'Array.prototype.push': 'push',
  'Array.prototype.pop': 'pop',
  'Array.prototype.splice': 'splice',
  'Number.prototype.toFixed': 'to-fixed',
})

// The DataView getters, bound: `get(view, offset, littleEndian)`.
const VIEW_GETTERS = new Set(
  [
    'Int8',
    'Uint8',
    'Int16',
    'Uint16',
    'Int32',
    'Uint32',
    'Float32',
    'Float64',
  ].map((type) => `DataView.prototype.get${type}`),
)

// A function declaration's text with its parameters and own `var`s renamed in order.
function shapeOf(fn) {
  const names = new Map()
  for (const param of fn.params) names.set(param.name, `p${names.size}`)
  t.traverseFast(fn.body, (node) => {
    if (t.isVariableDeclarator(node) && t.isIdentifier(node.id))
      if (!names.has(node.id.name)) names.set(node.id.name, `p${names.size}`)
  })
  const renamed = t.cloneNode(fn, true, true)
  renamed.id = t.identifier('f')
  t.traverseFast(renamed, (node) => {
    if (t.isIdentifier(node) && names.has(node.name))
      node.name = names.get(node.name)
  })
  return generate(renamed, { compact: false }).code.replace(/\s+/g, ' ')
}

// A constructor storing its parameters on `this`, in order: `this.a = p0, this.b = p1, …`.
function constructorFields(fn) {
  const [statement, ...rest] = fn.body.body
  if (rest.length || !t.isExpressionStatement(statement)) return null
  const items = t.isSequenceExpression(statement.expression)
    ? statement.expression.expressions
    : [statement.expression]
  const fields = []
  for (const [index, item] of items.entries()) {
    const stores =
      t.isAssignmentExpression(item, { operator: '=' }) &&
      t.isMemberExpression(item.left) &&
      t.isThisExpression(item.left.object) &&
      !item.left.computed &&
      t.isIdentifier(item.right, { name: fn.params[index]?.name })
    if (!stores) return null
    fields.push(item.left.property.name)
  }
  return fields.length === fn.params.length ? fields : null
}

function functionMeaning(fn) {
  const shape = FUNCTION_SHAPES[shapeOf(fn)]
  if (shape) return shape
  const fields = constructorFields(fn)
  return fields ? { kind: 'record', fields } : null
}

class Prelude {
  constructor(top) {
    this.top = top
    this.values = new Map()
    // Every prelude statement or declarator that sets a name: a later write of it is none of these.
    this.setters = new Map()
    this.declared = new Set()
    for (const statement of top.body.body) {
      if (t.isVariableDeclaration(statement))
        for (const d of statement.declarations) this.declared.add(d.id.name)
      if (t.isFunctionDeclaration(statement)) {
        this.declared.add(statement.id.name)
        this.setBy(statement.id.name, statement)
        this.values.set(statement.id.name, {
          kind: 'function',
          node: statement,
          meaning: functionMeaning(statement),
        })
      }
    }
  }

  // The value of an expression the prelude runs, or null when it is none of the known kinds.
  value(node) {
    if (t.isIdentifier(node)) {
      if (this.values.has(node.name)) return this.values.get(node.name)
      return this.declared.has(node.name)
        ? null
        : { kind: 'builtin', name: node.name }
    }
    if (t.isMemberExpression(node) && !node.computed) {
      const object = this.value(node.object)
      return object?.kind === 'builtin'
        ? { kind: 'builtin', name: `${object.name}.${node.property.name}` }
        : null
    }
    if (t.isCallExpression(node)) return this.bound(node)
    return null
  }

  // `binder(m)`, or `m.bind(m)` for a built-in method `m`: `m` bound to be called as a function.
  bound(node) {
    const [argument, ...rest] = node.arguments
    if (rest.length || !argument) return null
    const target = this.value(argument)
    if (target?.kind !== 'builtin') return null
    const callee = this.value(node.callee)
    const binds =
      callee?.meaning?.kind === 'binder' ||
      (callee?.kind === 'builtin' &&
        callee.name === `${target.name}.bind` &&
        target.name === 'Function.prototype.call')
    return binds ? { kind: 'bound', name: target.name } : null
  }

  // The prelude's `typeof` chain that sets one name to the global object, else throws.
  globalChain(statement) {
    let name = null
    let node = statement
    while (t.isIfStatement(node)) {
      const set = t.isExpressionStatement(node.consequent)
        ? node.consequent.expression
        : null
      const assigns =
        t.isAssignmentExpression(set, { operator: '=' }) &&
        t.isIdentifier(set.left) &&
        t.isIdentifier(set.right) &&
        GLOBAL_OBJECT_NAMES.has(set.right.name) &&
        !this.declared.has(set.right.name)
      if (!assigns || (name && name !== set.left.name)) return null
      name = set.left.name
      node = node.alternate
    }
    // The last branch throws, or tests one more name and throws, then assigns it.
    const last = t.isBlockStatement(node) ? node.body : [node]
    const ends = last.every(
      (s) =>
        t.isThrowStatement(s) ||
        (t.isIfStatement(s) &&
          !s.alternate &&
          t.isThrowStatement(s.consequent)) ||
        (t.isExpressionStatement(s) &&
          t.isAssignmentExpression(s.expression, { operator: '=' }) &&
          t.isIdentifier(s.expression.left, { name }) &&
          t.isIdentifier(s.expression.right) &&
          GLOBAL_OBJECT_NAMES.has(s.expression.right.name)),
    )
    return ends && last.length ? name : null
  }

  setBy(name, node) {
    if (!this.setters.has(name)) this.setters.set(name, new Set())
    this.setters.get(name).add(node)
  }

  // Runs the statements up to the first one that could run program code.
  run() {
    for (const statement of this.top.body.body) {
      if (t.isFunctionDeclaration(statement)) continue
      if (t.isIfStatement(statement)) {
        const name = this.globalChain(statement)
        if (!name) return
        this.values.set(name, { kind: 'global-object' })
        this.setBy(name, statement)
        continue
      }
      if (!t.isVariableDeclaration(statement)) return
      for (const d of statement.declarations) {
        if (!t.isIdentifier(d.id)) return
        if (!d.init) continue
        this.setBy(d.id.name, d)
        const value = this.value(d.init)
        if (value) this.values.set(d.id.name, value)
        else if (!inert(d.init)) return
        else this.values.delete(d.id.name)
      }
    }
  }
}

// An initializer that runs no program code: a literal, `void <literal>`, an empty literal.
function inert(node) {
  return (
    t.isLiteral(node) ||
    (t.isUnaryExpression(node, { operator: 'void' }) &&
      t.isLiteral(node.argument)) ||
    (t.isArrayExpression(node) && !node.elements.length) ||
    (t.isObjectExpression(node) && !node.properties.length)
  )
}

// The meaning a proved value gives a helper, or null.
function meaningOf(value) {
  if (value.kind === 'bound' && Object.hasOwn(BOUND_METHODS, value.name))
    return { kind: BOUND_METHODS[value.name] }
  if (value.kind === 'bound' && VIEW_GETTERS.has(value.name))
    return {
      kind: 'view-get',
      type: value.name.slice('DataView.prototype.get'.length),
    }
  if (value.kind === 'builtin') return { kind: 'builtin', name: value.name }
  if (value.kind === 'global-object') return { kind: 'global-object' }
  if (value.kind === 'function' && value.meaning) return value.meaning
  return null
}

// The names the prelude sets that nothing else in the program writes, each with its value and setters.
function settledNames(prelude) {
  const byName = new Map()
  for (const found of hostOccurrences(
    prelude.top,
    new Set(prelude.values.keys()),
  )) {
    if (!byName.has(found.node.name)) byName.set(found.node.name, [])
    byName.get(found.node.name).push(found)
  }
  return [...prelude.values]
    .map(([name, value]) => ({
      name,
      value,
      setters: prelude.setters.get(name) ?? new Set(),
    }))
    .filter(
      ({ name, setters }) =>
        !(byName.get(name) ?? []).some((found) =>
          writtenBeside(found, setters),
        ),
    )
}

/**
 * The declarators of `top`'s prelude that capture a built-in, itself or bound (`Y(m)`), for a name
 * nothing writes again: the helpers the interpreters of `top`'s islands are given, read or not.
 */
export function builtinCaptures(top) {
  const prelude = new Prelude(top)
  prelude.run()
  return settledNames(prelude)
    .filter(({ value }) => value.kind === 'builtin' || value.kind === 'bound')
    .flatMap(({ setters }) => [...setters])
    .filter((setter) => t.isVariableDeclarator(setter))
}

/**
 * The helpers of `top` (the program's outer function), as a Map from name to meaning:
 * `{ kind }` one of `call`, `apply`, `push`, `pop`, `splice` (a built-in method bound to be
 * called with its receiver first), `to-fixed` (`toFixed`, bound the same way), `view-get` (with
 * `type`, a bound DataView getter), `copy`, `unbound` (throws ReferenceError), `record` (with `fields`), `builtin` (with `name`, a global's dotted path), `global-object`. A name the prelude
 * sets is a helper only when nothing in the program writes it again.
 */
export function readPrelude(top) {
  const prelude = new Prelude(top)
  prelude.run()
  const helpers = new Map()
  for (const { name, value } of settledNames(prelude)) {
    const meaning = meaningOf(value)
    if (meaning) helpers.set(name, meaning)
  }
  return helpers
}

// Whether the occurrence `found` writes the name other than by one of its prelude `setters`
// (declarators, function declarations, the global chain's if statement).
const writtenBeside = (found, setters) =>
  isWrite(found) &&
  !setters.has(found.parent) &&
  ![...setters].some((s) => t.isIfStatement(s) && contains(s, found.parent))
