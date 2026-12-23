import * as t from '@babel/types'
import { isRegisterVariable } from './slot-arrays/slot-arrays.js'
import { BINARY, KEEPS_LEFT, UNARY, primitive } from './syntax/operators.js'

// A bounded evaluator of a function's own statements over constants: what a string decode does,
// read statically. Its values are primitives, arrays it made or was given, the built-in `String`,
// a string's `slice`, functions it may call, and opaque values (a parameter it
// does not know). It evaluates assignments to names, sequences, `++`, `while`, `if`, blocks and
// `return`, the operators on primitives, a value's truth, and these calls: a string's
// `charCodeAt`, `String.fromCharCode`, an array's `push` and `join`, and a function it was given,
// in a fresh frame. Anything else, and any operation on an
// opaque value, refuses: nothing of the program runs.

/** The built-in `String`, as a value. */
export const STRING = Object.freeze({ builtin: 'String' })

/** A value the evaluator does not know, which it may only copy. */
export const OPAQUE = Object.freeze({ opaque: true })

// A string's `slice`, as a value: read and tested, never called.
const SLICE = Object.freeze({ builtin: 'String.prototype.slice' })

/**
 * A function the evaluator may call, as a value: `node`, a function of identifier parameters
 * holding no function and reading neither `this` nor `arguments`, whose free names the caller's
 * `globals` give.
 */
export function functionValue(node) {
  const own = new Set(node.params.map((p) => p.name))
  t.traverseFast(node.body, (child) => {
    if (t.isVariableDeclarator(child) && t.isIdentifier(child.id))
      own.add(child.id.name)
  })
  return Object.freeze({ function: node, own })
}

// Steps one evaluation, its calls included, may take before it refuses; calls it may nest.
const BUDGET = 5000000
const DEPTH = 64

class Refusal extends Error {}

const refuse = (why) => {
  throw new Refusal(why)
}

// Adds `value` to the Set at `map[a][b]`.
function record(map, a, b, value) {
  if (!map.has(a)) map.set(a, new Map())
  const inner = map.get(a)
  if (!inner.has(b)) inner.set(b, new Set())
  inner.get(b).add(value)
}

// A primitive operand, or a refusal: an array or a built-in would run its conversions.
function operand(value) {
  if (!primitive(value)) refuse('an operand is no primitive')
  return value
}

// A value's truth: a primitive's, and true for the evaluator's arrays and built-ins (their
// conversion to a boolean runs nothing); an opaque value refuses.
function truth(value) {
  if (value === OPAQUE) refuse('an opaque value tested')
  return primitive(value) ? Boolean(value) : true
}

// A member key as a property name: a computed key's value, else the identifier's name.
const index = (value) => (typeof value === 'number' ? value : String(value))

/**
 * One evaluation: `names` are the values known before it starts (a Map from name to value), read
 * when a name is not yet written; `reads` and `writes` collect the names it read and wrote.
 * `options`: `globals`, the names a called function's free names read (a Map); `fixed`, arrays it
 * must not change (a Set); `partial`, arrays whose length it does not know (a Set); `budget` and
 * `depth`, shared with the evaluation that called it. Its
 * caller may set `unit` (a node) before each part it runs: each write is then recorded with the
 * unit that made it (`writer`, by name), and each read of a written value with the unit that read
 * it and the unit that wrote it (`seen`: a Map from writing unit to a Map from name to the Set of
 * reading units), and `deps` the converse (from reading unit to name to writing units). A unit
 * that pushes onto an array counts as a writer of each name read holding that array; one that
 * called `String.fromCharCode` is in `fromCodes`.
 */
export class Evaluation {
  constructor(names, options = {}) {
    this.names = names
    this.globals = options.globals ?? new Map()
    this.fixed = options.fixed ?? new Set()
    this.partial = options.partial ?? new Set()
    this.budget = options.budget ?? { steps: 0 }
    this.depth = options.depth ?? 0
    this.values = new Map()
    this.reads = new Set()
    this.writes = new Set()
    this.unit = null
    this.writer = new Map()
    this.changers = new Map()
    this.seen = new Map()
    this.deps = new Map()
    this.fromCodes = new Set()
  }

  lookup(name) {
    this.reads.add(name)
    if (this.values.has(name)) {
      this.see(name)
      return this.values.get(name)
    }
    if (this.names.has(name)) return this.names.get(name)
    return refuse(`an unknown name: ${name}`)
  }

  // Records that the current unit read `name`'s value: from the unit that wrote it, and from each
  // unit that changed the array it holds.
  see(name) {
    if (!this.unit) return
    const writers = new Set(this.changers.get(this.values.get(name)) ?? [])
    if (this.writer.has(name)) writers.add(this.writer.get(name))
    for (const writer of writers) {
      record(this.seen, writer, name, this.unit)
      record(this.deps, this.unit, name, writer)
    }
  }

  // Records that the current unit changed `array`.
  change(array) {
    if (this.fixed.has(array)) refuse('a fixed array changed')
    if (!this.unit) return
    if (!this.changers.has(array)) this.changers.set(array, new Set())
    this.changers.get(array).add(this.unit)
  }

  assign(name, value) {
    this.writes.add(name)
    this.values.set(name, value)
    if (this.unit) this.writer.set(name, this.unit)
  }

  /** Runs the declarator `node` of a `var`: its value, when it has one, assigned. */
  declare(node) {
    if (!t.isIdentifier(node.id)) refuse('a pattern declared')
    if (node.init) this.assign(node.id.name, this.value(node.init))
  }

  step() {
    if (++this.budget.steps > BUDGET) refuse('the step budget is spent')
  }

  member(node) {
    const object = this.value(node.object)
    const key = node.computed
      ? index(operand(this.value(node.property)))
      : node.property.name
    if (typeof object === 'string' || Array.isArray(object)) {
      if (key === 'length' && this.partial.has(object))
        refuse('the length of a partial array')
      if (key === 'length') return object.length
      // An index the array lacks (a hole a caller left for an unknown entry) refuses.
      if (Number.isInteger(key) && key >= 0)
        return key in Object(object) || key >= object.length
          ? object[key]
          : refuse('an index the array lacks')
    }
    if (typeof object === 'string' && key === 'slice') return SLICE
    if (typeof object === 'number' && key === 'slice') return undefined
    return refuse('a member the evaluator does not read')
  }

  call(node) {
    const callee = node.callee
    if (node.arguments.some((a) => t.isSpreadElement(a))) refuse('a spread')
    if (!t.isMemberExpression(callee)) return this.callValue(node)
    if (t.isSuper(callee.object)) refuse('a call of super')
    const object = this.value(callee.object)
    const key = callee.computed
      ? index(operand(this.value(callee.property)))
      : callee.property.name
    const args = node.arguments.map((a) => this.value(a))
    if (typeof object === 'string' && key === 'charCodeAt')
      return object.charCodeAt(operand(args[0]))
    if (object === STRING && key === 'fromCharCode') {
      if (this.unit) this.fromCodes.add(this.unit)
      return String.fromCharCode(...args.map(operand))
    }
    if (Array.isArray(object) && key === 'push') {
      this.change(object)
      return object.push(...args)
    }
    if (Array.isArray(object) && key === 'join' && args.length === 1) {
      object.forEach(operand)
      return object.join(operand(args[0]))
    }
    return refuse('a call the evaluator does not make')
  }

  // A call of a function value.
  callValue(node) {
    const callee = this.value(node.callee)
    const args = node.arguments.map((a) => this.value(a))
    return this.invoke(callee, args)
  }

  // Runs the function value `fn` with `args` in a fresh frame: its parameters given, its free
  // names the globals; it may write only its own names.
  invoke(fn, args) {
    if (!fn?.function) refuse('a call of no function the evaluator knows')
    if (this.depth >= DEPTH) refuse('calls nest too deep')
    const names = new Map(
      [...this.globals].filter(([name]) => !fn.own.has(name)),
    )
    fn.function.params.forEach((p, k) => names.set(p.name, args[k]))
    const frame = new Evaluation(names, {
      globals: this.globals,
      fixed: this.fixed,
      partial: this.partial,
      budget: this.budget,
      depth: this.depth + 1,
    })
    const done = frame.block(fn.function.body.body)
    if ([...frame.writes].some((name) => !fn.own.has(name)))
      refuse('a called function writes a name not its own')
    return done ? done.returned : undefined
  }

  assignment(node) {
    if (!t.isIdentifier(node.left)) refuse('an assignment to no name')
    const name = node.left.name
    if (node.operator === '=') {
      const value = this.value(node.right)
      this.assign(name, value)
      return value
    }
    const operator = node.operator.slice(0, -1)
    if (!Object.hasOwn(BINARY, operator)) refuse('a logical assignment')
    const value = BINARY[operator](
      operand(this.lookup(name)),
      operand(this.value(node.right)),
    )
    this.assign(name, value)
    return value
  }

  update(node) {
    if (!t.isIdentifier(node.argument)) refuse('an update of no name')
    const old = this.lookup(node.argument.name)
    if (typeof old !== 'number') refuse('an update of no number')
    const value = node.operator === '++' ? old + 1 : old - 1
    this.assign(node.argument.name, value)
    return node.prefix ? value : old
  }

  /** The value of the expression `node`, or a refusal. */
  value(node) {
    this.step()
    const value = this.evaluate(node)
    if (value === OPAQUE && !t.isIdentifier(node)) refuse('an opaque value')
    return value
  }

  evaluate(node) {
    switch (node.type) {
      case 'StringLiteral':
      case 'NumericLiteral':
      case 'BooleanLiteral':
        return node.value
      case 'NullLiteral':
        return null
      case 'Identifier':
        return this.lookup(node.name)
      case 'ArrayExpression':
        return node.elements.map((e) =>
          !e || t.isSpreadElement(e)
            ? refuse('a hole or spread')
            : this.value(e),
        )
      case 'SequenceExpression':
        return node.expressions.map((e) => this.value(e)).at(-1)
      case 'AssignmentExpression':
        return this.assignment(node)
      case 'UpdateExpression':
        return this.update(node)
      case 'MemberExpression':
        return this.member(node)
      case 'CallExpression':
        return this.call(node)
      default:
        return this.operator(node)
    }
  }

  operator(node) {
    if (t.isBinaryExpression(node) && Object.hasOwn(BINARY, node.operator)) {
      const left = operand(this.value(node.left))
      return BINARY[node.operator](left, operand(this.value(node.right)))
    }
    if (t.isUnaryExpression(node, { operator: '!' }))
      return !truth(this.value(node.argument))
    if (t.isUnaryExpression(node) && Object.hasOwn(UNARY, node.operator))
      return UNARY[node.operator](operand(this.value(node.argument)))
    if (t.isLogicalExpression(node)) {
      const left = this.value(node.left)
      if (left === OPAQUE) refuse('an opaque value tested')
      return KEEPS_LEFT[node.operator](left) ? left : this.value(node.right)
    }
    if (t.isConditionalExpression(node))
      return this.value(
        truth(this.value(node.test)) ? node.consequent : node.alternate,
      )
    return refuse(`an expression the evaluator does not read: ${node.type}`)
  }

  /**
   * Runs the statement `node`: returns `{ returned }` when it returns, else null; refuses what it
   * does not read (a `break`, a `continue`, a loop other than `while`, a declaration other than
   * `var` or the slot program's backend `let`). The backend declares its `let`s at the function
   * body's top, before any code of the function runs (`isRegisterVariable`), so each holds a value
   * as a `var` of the function would.
   */
  run(node) {
    this.step()
    switch (node.type) {
      case 'ExpressionStatement':
        this.value(node.expression)
        return null
      case 'VariableDeclaration':
        if (
          node.kind !== 'var' &&
          !(
            node.kind === 'let' &&
            node.declarations.every((d) => isRegisterVariable(d.id))
          )
        )
          refuse('a lexical declaration')
        for (const d of node.declarations) this.declare(d)
        return null
      case 'EmptyStatement':
        return null
      case 'BlockStatement':
        return this.block(node.body)
      case 'LabeledStatement':
        if (!t.isBlockStatement(node.body)) refuse('a labeled loop')
        return this.run(node.body)
      case 'IfStatement': {
        const test = truth(this.value(node.test))
        const arm = test ? node.consequent : node.alternate
        return arm ? this.run(arm) : null
      }
      case 'WhileStatement':
        while (truth(this.value(node.test))) {
          const done = this.run(node.body)
          if (done) return done
        }
        return null
      case 'ReturnStatement':
        return {
          returned: node.argument ? this.value(node.argument) : undefined,
        }
      default:
        return refuse(`a statement the evaluator does not run: ${node.type}`)
    }
  }

  block(statements) {
    for (const statement of statements) {
      const done = this.run(statement)
      if (done) return done
    }
    return null
  }
}

/**
 * Runs `method` (a method name of `evaluation`: `run`, `block`, `value` or `declare`) on `node`, returning
 * `{ result }`, or null when the evaluation refuses.
 */
export function attempt(evaluation, method, node) {
  try {
    return { result: evaluation[method](node) }
  } catch (error) {
    if (error instanceof Refusal) return null
    throw error
  }
}

/**
 * Calls the function value `fn` with `args` in `evaluation`, returning `{ result }`, or null when
 * the evaluation refuses.
 */
export function attemptCall(evaluation, fn, args) {
  try {
    return { result: evaluation.invoke(fn, args) }
  } catch (error) {
    if (error instanceof Refusal) return null
    throw error
  }
}
