import * as t from '@babel/types'
import { foldValue } from './flow.js'
import { ValueLowering, register } from './lower-values.js'
import { LoweringRefusal } from './lowering-refusal.js'

// The bytecode try protocol inside an instruction's lowering: a thrown completion record of the
// normal type leaves the try (from its body with the handler popped), the record stack's top in a
// catch body is the caught exception, and code no path reaches keeps its record throws.

const fail = (code, detail) => {
  throw new LoweringRefusal(code, detail)
}

/** The try-protocol methods an instruction lowering shares. */
export class TryLowering extends ValueLowering {
  // A bytecode try's normal completion, a record of the normal type thrown: from the body, the
  // handler goes and the code joins after the try; from the catch body, it joins.
  completion(value, path) {
    const roles = this.fn.protocol?.roles
    const at = this.fn.regions.get(this.pc)
    const normal =
      roles &&
      value.fields.join() === roles.fields.join() &&
      foldValue(this.resolveConstants(value.args[0], path), path.consts)?.v ===
        roles.normal
    // Code no path reaches keeps its throw: the record made by its own helper.
    if (this.fn.unreached && !at) return this.throwRecord(value, path)
    if (!normal || !at || at.region === 'after')
      fail(
        'island-try',
        `a ${value.fields.join(',')} record thrown at ${this.pc}`,
      )
    if (at.region === 'body') this.fn.emit({ kind: 'handler-pop' })
    this.fn.jump(this.fn.instructionLabel(at.attempt.join))
    return 'end'
  }

  throwRecord(value, path) {
    const callee = this.fn.register()
    this.fn.emit({
      kind: 'assign',
      destination: callee,
      value: { kind: 'expression', node: t.identifier(value.name) },
    })
    const record = this.fn.register()
    this.fn.emit({
      kind: 'call',
      mode: 'construct',
      destination: record,
      callee,
      receiver: { kind: 'none' },
      arguments: {
        kind: 'fixed',
        registers: value.args.map((a) => this.reg(a, path)),
      },
    })
    this.fn.emit({ kind: 'throw', source: record })
    return 'end'
  }

  // In a catch body, the record stack's top is what the try caught: its `value` the exception, its
  // `type` the throw type.
  caughtRead(effect, path) {
    const roles = this.fn.protocol?.roles
    const at = this.fn.regions.get(this.pc)
    const object = effect.object
    const top =
      roles &&
      object.k === 'own' &&
      object.name === roles.records &&
      this.isTop(roles.records, effect.key)
    if (top && at?.region === 'catch') {
      path.vals.set(
        effect.result.id,
        Object.freeze({ k: 'caught-record', attempt: at.attempt }),
      )
      return true
    }
    const record = this.resolve(object, path)
    if (record.k !== 'caught-record' || effect.key.k !== 'const') return false
    if (effect.key.v === 'value')
      path.vals.set(effect.result.id, register(record.attempt.exception))
    else if (effect.key.v === 'type')
      path.vals.set(
        effect.result.id,
        Object.freeze({ k: 'const', v: roles.throws }),
      )
    else fail('island-try', `the caught record's ${effect.key.v}`)
    return true
  }
}
