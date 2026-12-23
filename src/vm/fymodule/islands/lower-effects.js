import * as t from '@babel/types'
import { foldValue } from './flow.js'
import { LoweringRefusal } from './lowering-refusal.js'
import { CallLowering } from './lower-calls.js'
import { Path, register } from './lower-values.js'
import { constant, show } from './values.js'

// One island instruction's effects written as cases of a program model function: island
// registers, the operand stack's slots, the return slot and the reset names are the function's
// registers; owner storage holds constants; the call protocol is one call; a return signal is a
// return. Each path through the effects (run-time tests split it) ends in a jump to the next
// instruction, or in a return or throw.

const fail = (code, detail) => {
  throw new LoweringRefusal(code, detail)
}

// Whether `value` (any nested record) refers to `place` on entry: an island register by its
// index, a reset name by its name.
function refersTo(value, place, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return false
  seen.add(value)
  if (value.k === 'reg' && value.i === place) return true
  if (value.k === 'own' && value.name === place) return true
  return Object.values(value).some((v) =>
    Array.isArray(v)
      ? v.some((x) => refersTo(x, place, seen))
      : refersTo(v, place, seen),
  )
}

/** Lowers instruction `pc` (state `state`, the flow's) into function builder `fn`. */
export class InstructionLowering extends CallLowering {
  constructor(fn, pc, effects, state) {
    super()
    this.fn = fn
    this.pc = pc
    this.effects = effects
    this.state = state
  }

  lower() {
    const path = new Path(this.state)
    this.run(this.effects, path)
  }

  // ----- effects

  run(effects, path) {
    for (const [k, effect] of effects.entries()) {
      const rest = effects.slice(k + 1)
      const go = this.step(effect, rest, path)
      if (go === 'end') return
      if (go === 'forked') return
    }
    this.fn.jump(this.fn.instructionLabel((path.next ?? this.pc) + 1))
  }

  step(effect, rest, path) {
    switch (effect.op) {
      case 'register':
        return this.writeRegister(effect.index, effect.value, rest, path)
      case 'pc':
        return this.setPc(effect.value, rest, path)
      case 'own-write':
        return this.ownWrite(effect, rest, path)
      case 'read':
        return this.read(effect, path)
      case 'write':
        return this.write(effect, path)
      case 'delete': {
        const destination = this.fn.register()
        this.fn.emit({
          kind: 'property-delete',
          destination,
          object: this.reg(effect.object, path),
          key: this.reg(effect.key, path),
        })
        path.vals.set(effect.result.id, register(destination))
        return null
      }
      case 'push':
      case 'pop':
      case 'splice':
        return this.stack(effect, path)
      case 'call':
      case 'construct':
        return this.call(effect, path)
      case 'record':
        path.vals.set(
          effect.result.id,
          Object.freeze({
            k: 'record',
            fields: effect.fields,
            args: effect.args,
            name: effect.name,
          }),
        )
        return null
      case 'copy':
        path.vals.set(effect.result.id, Object.freeze({ k: 'scope-copy' }))
        return null
      case 'closure':
        return this.closure(effect, rest, path)
      case 'throw':
        return this.throwEffect(effect, path)
      case 'unbound':
        return this.unbound(effect.name, path)
      case 'if':
        return this.branchEffect(effect, rest, path)
      case 'try-finally':
        this.run([...effect.body, ...effect.finally, ...rest], path)
        return 'forked'
      default:
        return fail('island-lower-effect', effect.op)
    }
  }

  // A register write: the old value is copied first when the rest still reads it.
  // `reg i` is the register's value on entry to the instruction: the first write copies it when
  // the rest still reads it, and the copy stands for it to the instruction's end. The flow's
  // register constants are entry values too, so a write leaves them.
  writeRegister(index, value, rest, path) {
    const destination = this.fn.islandRegister(index)
    this.keepEntryValue(index, destination, rest, path)
    this.into(destination, value, path)
    return null
  }

  // Copies `place`'s value on entry (an island register's index, a reset name; model register
  // `index`) before its first write, when the rest of the instruction still reads it.
  keepEntryValue(place, index, rest, path) {
    const reads =
      refersTo(rest, place) || refersTo([...path.vals.values()], place)
    if (!reads || path.subst.has(place)) return
    const copy = this.fn.register()
    this.fn.emit({
      kind: 'assign',
      destination: copy,
      value: { kind: 'register', index },
    })
    path.subst.set(place, copy)
  }

  setPc(value, rest, path) {
    const fromPc =
      value.k === 'op' &&
      value.o === '+' &&
      value.a.k === 'own' &&
      value.a.role === 'pc'
    if (fromPc && value.b.k === 'const') path.next = this.pc + value.b.v
    else if (value.k === 'const') path.next = value.v
    else if (value.k === 'own' && value.role === 'pc') return null
    else if (
      fromPc &&
      value.b.k === 'cond' &&
      value.b.a.k === 'const' &&
      value.b.b.k === 'const'
    ) {
      const test = this.reg(value.b.test, path)
      const otherwise = this.fn.label()
      this.fn.branch(test, 'false', otherwise)
      const yes = new Path(path)
      yes.next = this.pc + value.b.a.v
      yes.truth.set(show(value.b.test), true)
      this.run(rest, yes)
      this.fn.place(otherwise)
      const no = new Path(path)
      no.next = this.pc + value.b.b.v
      no.truth.set(show(value.b.test), false)
      this.run(rest, no)
      return 'forked'
    } else fail('island-lower-pc', show(value))
    return null
  }

  ownWrite(effect, rest, path) {
    switch (effect.role) {
      case 'storage': {
        const folded = foldValue(
          this.resolveConstants(effect.value, path),
          path.consts,
        )
        if (!folded)
          fail('island-storage', `${effect.name} = ${show(effect.value)}`)
        path.consts.set(effect.name, folded.v)
        return null
      }
      case 'reset': {
        const destination = this.fn.resetRegister(effect.name)
        this.keepEntryValue(effect.name, destination, rest, path)
        // `path.consts` holds the name's value on entry, as the effect's value reads it.
        const folded = foldValue(
          this.resolveConstants(effect.value, path),
          path.consts,
        )
        this.into(destination, folded ?? effect.value, path)
        return null
      }
      case 'arguments': {
        const v = this.resolve(effect.value, path)
        path.args = v.k === 'own' && v.role === 'arguments' ? null : v
        return null
      }
      case 'scope':
      case 'registers': {
        const v = this.resolve(effect.value, path)
        if (v.k === 'own' && v.role === effect.role) return null
        return fail('island-frame-write', `${effect.role} = ${show(v)}`)
      }
      default:
        return fail(
          'island-frame-write',
          `${effect.role} = ${show(effect.value)}`,
        )
    }
  }

  // Whether `key` is `<stack>.length - 1`, the top of `stack`.
  isTop(stack, key) {
    return (
      key.k === 'op' &&
      key.o === '-' &&
      key.a.k === 'len' &&
      key.a.of === stack &&
      key.b.k === 'const' &&
      key.b.v === 1
    )
  }

  frameSlot(object, key) {
    const returns =
      object.k === 'own' &&
      object.role === 'frame-stack' &&
      object.name === this.fn.returnStack
    return returns && this.isTop(object.name, key)
  }

  read(effect, path) {
    if (this.frameSlot(effect.object, effect.key)) {
      path.vals.set(effect.result.id, register(this.fn.returnSlot))
      return null
    }
    if (this.caughtRead(effect, path)) return null
    const repeated = this.repeatedRead(effect.result)
    if (repeated) {
      path.vals.set(effect.result.id, this.resolve(repeated, path))
      return null
    }
    if (this.globalUndefined(effect.object, effect.key, path)) {
      path.vals.set(effect.result.id, constant(undefined))
      return null
    }
    const object = this.resolve(effect.object, path)
    if (object.k === 'own' && object.role !== 'arguments')
      fail('island-lower-read', show(object))
    const destination = this.fn.register()
    this.fn.emit({
      kind: 'property-read',
      destination,
      object: this.reg(object, path),
      key: this.reg(effect.key, path),
    })
    path.vals.set(effect.result.id, register(destination))
    return null
  }

  write(effect, path) {
    if (this.frameSlot(effect.object, effect.key)) {
      this.into(this.fn.returnSlot, effect.value, path)
      return null
    }
    const object = this.resolve(effect.object, path)
    // Marking the caught record handled is the protocol's alone.
    if (
      object.k === 'caught-record' &&
      effect.key.k === 'const' &&
      effect.key.v === 'type'
    )
      return null
    if (object.k === 'own') fail('island-lower-write', show(object))
    this.fn.emit({
      kind: 'property-write',
      object: this.reg(object, path),
      key: this.reg(effect.key, path),
      value: this.reg(effect.value, path),
    })
    return null
  }

  // A value a stack slot keeps as it is: a machine object, not a register value.
  keptSymbolic(value) {
    return value.k === 'own' || value.k === 'scope-copy' || value.k === 'record'
  }

  stack(effect, path) {
    // An owner stack is the machine's storage object itself, not a value to look up.
    const stack =
      effect.stack.k === 'own' ? effect.stack : this.resolve(effect.stack, path)
    if (stack.k !== 'own') return this.arrayMethod(effect, stack, path)
    const depth = path.depth.get(stack.name) ?? 0
    const slot = (d) => `${stack.name}:${d}`
    if (effect.op === 'push') {
      const value = this.resolve(effect.value, path)
      if (this.keptSymbolic(value)) path.symbolic.set(slot(depth), value)
      else {
        path.symbolic.delete(slot(depth))
        this.into(this.fn.slot(stack.name, depth), value, path)
      }
      path.depth.set(stack.name, depth + 1)
      return null
    }
    if (effect.op === 'pop') {
      const kept = path.symbolic.get(slot(depth - 1))
      path.vals.set(
        effect.result.id,
        kept ?? register(this.fn.slot(stack.name, depth - 1)),
      )
      path.depth.set(stack.name, depth - 1)
      return null
    }
    const from = foldValue(
      this.resolveConstants(effect.from, path),
      path.consts,
    )
    if (!from || from.v < 0 || from.v > depth)
      fail('island-stack', show(effect.from))
    const registers = []
    for (let d = from.v; d < depth; d++) {
      if (path.symbolic.has(slot(d)))
        fail('island-stack', `a machine value spliced from ${stack.name}`)
      registers.push(this.fn.slot(stack.name, d))
    }
    path.vals.set(effect.result.id, Object.freeze({ k: 'slots', registers }))
    path.depth.set(stack.name, from.v)
    return null
  }

  closure(effect, rest, path) {
    const destination = this.fn.islandRegister(effect.register)
    this.keepEntryValue(effect.register, destination, rest, path)
    this.fn.closure(destination, effect.entry)
    return null
  }

  throwEffect(effect, path) {
    const value = this.resolve(effect.value, path)
    if (value.k === 'record' && value.fields[0] !== 't')
      return this.completion(value, path)
    if (value.k === 'record') {
      const [tag, carried] = value.args
      const returns =
        value.fields[0] === 't' &&
        tag.k === 'own' &&
        tag.name === this.fn.returnTag
      if (!returns)
        fail('island-try', `a ${value.fields.join(',')} record thrown`)
      this.fn.emit({ kind: 'return', source: this.reg(carried, path) })
      return 'end'
    }
    this.fn.emit({ kind: 'throw', source: this.reg(value, path) })
    return 'end'
  }

  // `throw new ReferenceError(name + " is not defined")`.
  unbound(name, path) {
    const message = this.fn.register()
    this.into(
      message,
      Object.freeze({
        k: 'op',
        o: '+',
        a: name,
        b: Object.freeze({ k: 'const', v: ' is not defined' }),
      }),
      path,
    )
    const constructor = this.fn.register()
    this.fn.emit({
      kind: 'assign',
      destination: constructor,
      value: { kind: 'expression', node: t.identifier('ReferenceError') },
    })
    const error = this.fn.register()
    this.fn.emit({
      kind: 'call',
      mode: 'construct',
      destination: error,
      callee: constructor,
      receiver: { kind: 'none' },
      arguments: { kind: 'fixed', registers: [message] },
    })
    this.fn.emit({ kind: 'throw', source: error })
    return 'end'
  }

  // A run-time test: a branch to one arm, the other falling through, each arm then running the
  // rest under the test's known value. The arm that falls through is the one written as the test's
  // body (the backend's conditional rule), so an else-arm that can only throw falls through: the
  // check reads as a guard and the then-arm's rest stays at the instruction's level, unnested
  // (`name in <global> ? <global>[name] : unbound(name)`, the interpreter's global read).
  branchEffect(effect, rest, path) {
    const test = effect.test
    if (
      test.k === 'op' &&
      test.o === 'in' &&
      this.globalUndefined(test.b, test.a, path)
    ) {
      this.armPath(effect, true, rest, path)
      return 'forked'
    }
    const known = foldValue(this.resolveConstants(test, path), path.consts)
    if (known) {
      this.run([...(known.v ? effect.then : effect.else), ...rest], path)
      return 'forked'
    }
    const condition = this.reg(test, path)
    const guard = onlyThrows(effect.else) && !onlyThrows(effect.then)
    const [first, second] = guard ? [false, true] : [true, false]
    const target = this.fn.label()
    this.fn.branch(condition, guard ? 'true' : 'false', target)
    this.armPath(effect, first, rest, path)
    this.fn.place(target)
    this.armPath(effect, second, rest, path)
    return 'forked'
  }

  // Whether `object` is the program's global object and `key` the constant name `undefined`: the
  // global object's `undefined` is neither writable nor configurable, so it is there and holds
  // `undefined` in any environment; checking it can never miss, reading it is the constant.
  globalUndefined(object, key, path) {
    if (object?.k !== 'global') return false
    const name = foldValue(this.resolveConstants(key, path), path.consts)
    return name?.k === 'const' && name.v === 'undefined'
  }

  // The arm the test's value `truth` selects, then the rest, under that known value.
  armPath(effect, truth, rest, path) {
    const arm = new Path(path)
    arm.truth.set(show(effect.test), truth)
    this.run([...(truth ? effect.then : effect.else), ...rest], arm)
  }
}

// Effects that run straight on: none ends the instruction, forks it or may return.
const STRAIGHT = new Set([
  'register',
  'own-write',
  'read',
  'write',
  'delete',
  'push',
  'pop',
  'splice',
  'call',
  'construct',
  'record',
  'copy',
])

// Whether an arm can only throw: straight effects ending in `unbound`, which always throws (a
// `throw` effect may lower to a return, a signal record).
function onlyThrows(effects) {
  return (
    effects.at(-1)?.op === 'unbound' &&
    effects.slice(0, -1).every((effect) => STRAIGHT.has(effect.op))
  )
}
