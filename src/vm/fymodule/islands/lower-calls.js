import * as t from '@babel/types'
import { register } from './lower-values.js'
import { LoweringRefusal } from './lowering-refusal.js'
import { TryLowering } from './lower-try.js'
import { show } from './values.js'

// The calls of an island instruction's effects, as model calls: a helper the prelude captured is
// called by its own binding, never named as the live built-in, and a method call reads its object
// once.

const fail = (code, detail) => {
  throw new LoweringRefusal(code, detail)
}

// Each effect of `effects` (nested ones included) in order, keyed by its result's id, with its
// position; an id two effects share is left out, so it matches nothing.
function producers(effects) {
  const found = new Map()
  const repeated = new Set()
  let position = 0
  const walk = (list) => {
    for (const effect of list) {
      const id = effect.result?.k === 'val' ? effect.result.id : null
      if (id !== null) {
        if (found.has(id)) repeated.add(id)
        found.set(id, { effect, position })
      }
      position++
      for (const key of ['body', 'finally', 'then', 'else'])
        if (Array.isArray(effect[key])) walk(effect[key])
    }
  }
  walk(effects)
  for (const id of repeated) found.delete(id)
  return found
}

// The arguments of each array method an effect calls; one not listed takes none.
const METHOD_ARGUMENTS = Object.freeze({
  push: ({ value }) => [value],
  splice: ({ from }) => [from],
})

/** The call lowering of an instruction's effects; `InstructionLowering` extends it. */
export class CallLowering extends TryLowering {
  // `push`, `pop` or `splice` on a value: a call of the helper the handler called, the prelude's
  // bound method, with the value first. The prelude captured the method when the program
  // started; naming it live (`Array.prototype.push`) would reach a method a page put there later.
  arrayMethod(effect, stack, path) {
    if (!effect.helper)
      fail('island-lower-effect', `${effect.op} without its helper`)
    const args = METHOD_ARGUMENTS[effect.op]?.(effect) ?? []
    const destination = this.fn.register()
    this.fn.emit({
      kind: 'call',
      mode: 'apply',
      destination,
      callee: this.helper(effect.helper),
      receiver: { kind: 'none' },
      arguments: {
        kind: 'fixed',
        registers: [stack, ...args].map((a) => this.reg(a, path)),
      },
    })
    path.vals.set(effect.result.id, register(destination))
    return null
  }

  // A register holding the prelude's helper `name`.
  helper(name) {
    const callee = this.fn.register()
    this.fn.emit({
      kind: 'assign',
      destination: callee,
      value: { kind: 'expression', node: t.identifier(name) },
    })
    return callee
  }

  argumentsOf(effect, path) {
    if (effect.args)
      return {
        kind: 'fixed',
        registers: effect.args.map((a) => this.reg(a, path)),
      }
    const spread = this.resolve(effect.spread, path)
    if (spread.k === 'slots')
      return { kind: 'fixed', registers: spread.registers }
    return { kind: 'array-register', registers: [this.reg(spread, path)] }
  }

  // A call. A method call whose handler reads the method's object again for the receiver takes
  // the first read as its receiver, and the backend writes `o[k](args)` (`methodObject`). Any
  // other call with a receiver through a helper calls that helper, the prelude's bound `apply` or
  // `call`, as the handler did: `a(f, o, args)`.
  call(effect, path) {
    let receiver = { kind: 'none' }
    if (effect.op === 'call' && effect.receiver) {
      const object = this.methodObject(effect)
      const r = this.resolve(object ?? effect.receiver, path)
      const nullish = r.k === 'const' && (r.v === null || r.v === undefined)
      if (!nullish && !object && effect.helper)
        return this.helperCall(effect, path)
      if (!nullish) receiver = { kind: 'register', index: this.reg(r, path) }
    }
    const callee = this.reg(effect.callee, path)
    const args = this.argumentsOf(effect, path)
    const destination = this.fn.register()
    this.fn.emit({
      kind: 'call',
      mode: effect.op === 'construct' ? 'construct' : 'apply',
      destination,
      callee,
      receiver,
      arguments: args,
    })
    path.vals.set(effect.result.id, register(destination))
    return null
  }

  // The method's object when the receiver reads the same host slot again: the method is a read
  // `o[k]` of a read `o` of a host name or the global object at a constant key, and the receiver
  // a read of that same name and key with nothing but reads between. The decode takes reading a
  // host slot to run no code (the host's arrays are only ever indexed), so the two reads give
  // one value. Null otherwise.
  methodObject(effect) {
    if (!this.producers) this.producers = producers(this.effects)
    const found = (value) =>
      value?.k === 'val' ? this.producers.get(value.id) : null
    const method = found(effect.callee)
    const receiver = found(effect.receiver)
    if (method?.effect.op !== 'read' || receiver?.effect.op !== 'read')
      return null
    const object = found(method.effect.object)
    if (object?.effect.op !== 'read') return null
    const slot = (read) =>
      ['host', 'global'].includes(read.object.k) && read.key.k === 'const'
        ? show(read.object) + '|' + show(read.key)
        : null
    const first = slot(object.effect)
    if (!first || first !== slot(receiver.effect)) return null
    if (this.writesBetween(object.position, receiver.position)) return null
    return method.effect.object
  }

  // The method's object a receiver read repeats, by the receiver read's result id: that read is
  // not written again, its value is the first read's (`methodObject`).
  repeatedRead(result) {
    if (!this.repeated) {
      this.repeated = new Map()
      const walk = (list) => {
        for (const effect of list) {
          if (effect.op === 'call' && effect.receiver?.k === 'val') {
            const object = this.methodObject(effect)
            if (object) this.repeated.set(effect.receiver.id, object)
          }
          for (const key of ['body', 'finally', 'then', 'else'])
            if (Array.isArray(effect[key])) walk(effect[key])
        }
      }
      walk(this.effects)
    }
    return result?.k === 'val' ? this.repeated.get(result.id) : undefined
  }

  // Whether any effect at a position strictly between `from` and `to` is not a read.
  writesBetween(from, to) {
    let position = 0
    let other = false
    const walk = (list) => {
      for (const effect of list) {
        if (position > from && position < to && effect.op !== 'read')
          other = true
        position++
        for (const key of ['body', 'finally', 'then', 'else'])
          if (Array.isArray(effect[key])) walk(effect[key])
      }
    }
    walk(this.effects)
    return other
  }

  // A call through the prelude's bound `apply` (`spread`) or `call` (`args`), written as the
  // handler made it: the helper called with the callee, the receiver, then the arguments.
  helperCall(effect, path) {
    const helper = this.helper(effect.helper)
    const head = [effect.callee, effect.receiver].map((a) => this.reg(a, path))
    let rest
    if (effect.args) rest = effect.args.map((a) => this.reg(a, path))
    else {
      const spread = this.resolve(effect.spread, path)
      if (spread.k === 'slots') {
        const array = this.fn.register()
        this.fn.emit({
          kind: 'array',
          destination: array,
          elements: spread.registers,
        })
        rest = [array]
      } else rest = [this.reg(spread, path)]
    }
    const destination = this.fn.register()
    this.fn.emit({
      kind: 'call',
      mode: 'apply',
      destination,
      callee: helper,
      receiver: { kind: 'none' },
      arguments: { kind: 'fixed', registers: [...head, ...rest] },
    })
    path.vals.set(effect.result.id, register(destination))
    return null
  }
}
