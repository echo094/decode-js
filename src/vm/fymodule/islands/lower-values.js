import * as t from '@babel/types'
import { foldValue } from './flow.js'
import { show } from './values.js'
import { LoweringRefusal } from './lowering-refusal.js'
import { MODEL_BINARY, MODEL_UNARY } from '../syntax/operators.js'

// The values side of lowering an island instruction: a symbolic value resolved against what the
// path knows (the effects' results, the registers copied, the arguments the call protocol set,
// the constants), and written into a register as model operations.

const fail = (code, detail) => {
  throw new LoweringRefusal(code, detail)
}

export const register = (index) => Object.freeze({ k: 'register', index })

/** A path through one instruction's effects: what it knows, per value. */
export class Path {
  constructor(from) {
    this.depth = new Map(from?.depth)
    this.consts = new Map(from?.consts)
    this.subst = new Map(from?.subst)
    this.vals = new Map(from?.vals)
    this.symbolic = new Map(from?.symbolic)
    this.truth = new Map(from?.truth)
    this.args = from?.args ?? null
    this.next = from?.next ?? null
  }
}

/** The value methods an instruction lowering shares; `fn` is its function builder. */
export class ValueLowering {
  // ----- values

  resolve(value, path) {
    switch (value?.k) {
      case 'val':
      case 'array':
      case 'object':
        return path.vals.get(value.id) ?? value
      case 'reg':
        return register(
          path.subst.get(value.i) ?? this.fn.islandRegister(value.i),
        )
      case 'own':
        return this.resolveOwn(value, path)
      case 'len': {
        // The flow keeps a depth only once a stack changes; an owner stack it has none for is
        // at its entry depth, 0.
        return Object.freeze({ k: 'const', v: path.depth.get(value.of) ?? 0 })
      }
      case 'cond': {
        const known = path.truth.get(show(value.test))
        if (known !== undefined)
          return this.resolve(known ? value.a : value.b, path)
        const test = foldValue(
          this.resolveConstants(value.test, path),
          path.consts,
        )
        if (test) return this.resolve(test.v ? value.a : value.b, path)
        return value
      }
      default:
        return value
    }
  }

  resolveOwn(value, path) {
    switch (value.role) {
      case 'arguments':
        return path.args ?? register(0)
      case 'storage': {
        if (!path.consts.has(value.name)) fail('island-storage', value.name)
        return Object.freeze({ k: 'const', v: path.consts.get(value.name) })
      }
      case 'reset':
        return register(
          path.subst.get(value.name) ?? this.fn.resetRegister(value.name),
        )
      default:
        return value
    }
  }

  // A value with owner storage, registers and the stack's lengths replaced by what the path
  // knows, for folding a test or a name.
  resolveConstants(value, path) {
    if (!value || typeof value !== 'object') return value
    if (value.k === 'own' && value.role === 'storage')
      return this.resolveOwn(value, path)
    if (value.k === 'len') return this.resolve(value, path)
    if (value.k === 'op')
      return {
        ...value,
        a: this.resolveConstants(value.a, path),
        b: this.resolveConstants(value.b, path),
      }
    if (value.k === 'un')
      return { ...value, a: this.resolveConstants(value.a, path) }
    return value
  }

  // A fresh array or object is one object however often the handler uses it (a push onto it, then
  // a read of it): it is written once, into a register of its own, which every later use on this
  // path reads.
  materialize(value, path) {
    const destination = this.fn.register()
    if (value.k === 'array')
      this.fn.emit({
        kind: 'array',
        destination,
        elements: value.items.map((x) => this.reg(x, path)),
      })
    else this.fn.emit({ kind: 'object', destination, pairs: [] })
    path.vals.set(value.id, register(destination))
    return destination
  }

  // The register holding `value`.
  reg(value, path) {
    const resolved = this.resolve(value, path)
    if (resolved.k === 'register') return resolved.index
    if (resolved.k === 'array' || resolved.k === 'object')
      return this.materialize(resolved, path)
    const destination = this.fn.register()
    this.into(destination, resolved, path)
    return destination
  }

  // Writes `value` into register `destination`.
  into(destination, value, path) {
    const v = this.resolve(value, path)
    const assign = (val) =>
      this.fn.emit({ kind: 'assign', destination, value: val })
    switch (v.k) {
      case 'register':
        return (
          v.index === destination ||
          assign({ kind: 'register', index: v.index })
        )
      case 'const':
        return assign(
          v.v === undefined
            ? { kind: 'undefined' }
            : { kind: 'literal', value: v.v },
        )
      case 'host':
      case 'helper':
      case 'global':
        if (!v.name) fail('island-lower-value', show(v))
        return assign({ kind: 'expression', node: t.identifier(v.name) })
      case 'this':
        return assign({ kind: 'this' })
      case 'op':
        if (!MODEL_BINARY.has(v.o)) fail('island-lower-value', show(v))
        return assign({
          kind: 'binary',
          operator: v.o,
          left: this.reg(v.a, path),
          right: this.reg(v.b, path),
        })
      case 'un':
        if (v.o === 'typeof')
          return assign({ kind: 'typeof', source: this.reg(v.a, path) })
        if (!MODEL_UNARY.has(v.o)) fail('island-lower-value', show(v))
        return assign({
          kind: 'unary',
          operator: v.o,
          source: this.reg(v.a, path),
        })
      case 'cond':
        return this.choose(destination, v, path)
      case 'array':
      case 'object':
        return assign({ kind: 'register', index: this.materialize(v, path) })
      case 'slots':
        return this.fn.emit({
          kind: 'array',
          destination,
          elements: v.registers,
        })
      default:
        return fail('island-lower-value', show(v))
    }
  }

  // `test ? a : b` into `destination`, branching on the test.
  choose(destination, value, path) {
    const test = this.reg(value.test, path)
    const otherwise = this.fn.label()
    const join = this.fn.label()
    this.fn.branch(test, 'false', otherwise)
    const yes = new Path(path)
    yes.truth.set(show(value.test), true)
    this.into(destination, value.a, yes)
    this.fn.jump(join)
    this.fn.place(otherwise)
    const no = new Path(path)
    no.truth.set(show(value.test), false)
    this.into(destination, value.b, no)
    this.fn.place(join)
  }
}
