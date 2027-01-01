import { decline } from '../refusal/refusal.js'

// The code of one function while it is written for the switch model, and the stack the decoder
// tracks for it. An operation names registers and places by objects, numbered once the function is
// complete, because writing a call moves code.

/** A register: `{ slot }` holds a stack value, `{ name }` a variable, `{ role }` anything else. */
export class Register {
  constructor(fields) {
    Object.assign(this, fields)
  }
}

/** A place in the code, that of the operation after it. */
export class Label {}

const literal = (value) => ({ kind: 'literal', value })

// A value on the tracked stack. `register` holds it, its slot and every one up to `top` in use;
// `start` is the item its code starts at. `scope` marks the scope object, `constant` a constant's
// `{ value, item }`, and `producer` the item that wrote it when nothing can have come between.
const entryOf = (register, start, more = {}) => ({
  register,
  start,
  top: register.slot,
  ...more,
})

export class FunctionCode {
  constructor() {
    // The code: `{ label }`, or `{ operation }`, which `dropped` takes out.
    this.items = []
    this.stack = []
    // Values at or below this depth do not come from the statement being read.
    this.settled = 0
    this.live = true
    this.labels = new Map()
    this.arrivals = new Map()
    this.values = 0
  }

  labelAt(pc) {
    if (!this.labels.has(pc)) this.labels.set(pc, new Label())
    return this.labels.get(pc)
  }

  place(label) {
    this.items.push({ label })
  }

  emit(operation) {
    const item = { operation }
    this.items.push(item)
    return item
  }

  assign(destination, value) {
    return this.emit({ kind: 'assign', destination, value })
  }

  copy(destination, source) {
    return this.assign(destination, { kind: 'register', index: source })
  }

  assignLiteral(destination, value) {
    return this.assign(destination, literal(value))
  }

  nextRegister() {
    return new Register({ slot: (this.stack.at(-1)?.top ?? -1) + 1 })
  }

  // Pushes the value `operation` writes to the register it is given. `start` is where the code of
  // the value starts, when it has operands.
  push(operation, start = this.items.length) {
    const register = this.nextRegister()
    const producer = this.emit({ ...operation, destination: register })
    const entry = entryOf(register, start, { producer })
    this.stack.push(entry)
    return entry
  }

  pushValue(value, start) {
    return this.push({ kind: 'assign', value }, start)
  }

  pushConstant(value) {
    const entry = this.pushValue(literal(value))
    entry.constant = { value, item: entry.producer }
  }

  pushScope() {
    this.stack.push(
      entryOf(this.nextRegister(), this.items.length, { scope: true }),
    )
  }

  popEntry() {
    // Code no path reaches is read from the depth before it, which may be too small.
    if (!this.stack.length && !this.live)
      return entryOf(this.nextRegister(), this.items.length)
    // A complete expression never takes what an earlier statement left.
    if (this.live && this.stack.length <= this.settled)
      decline(
        'unbalanced-stack',
        'An operation takes a value that is not there',
      )
    return this.stack.pop()
  }

  // The value on top, for an operation that computes with it.
  pop() {
    const entry = this.popEntry()
    if (entry.scope) decline('unresolved-name', 'The scope is used as a value')
    return entry
  }

  // The constant on top, for an operation that needs it now; its own code goes away.
  popConstant(code, message) {
    const entry = this.popEntry()
    if (!entry.constant) {
      if (this.live) decline(code, message)
      return null
    }
    entry.constant.item.dropped = true
    return entry.constant.value
  }

  // The value on top, written by the last operation there is.
  producedTop() {
    const entry = this.stack.at(-1)
    if (entry.producer || entry.scope) return entry
    this.stack.pop()
    return this.pushValue(
      { kind: 'register', index: entry.register },
      entry.start,
    )
  }

  // Makes the registers of `entries`, which hold one value on different paths, one register that is
  // no slot of the stack.
  ownRegister(entries) {
    const role = `value ${this.values++}`
    for (const { register } of entries) {
      delete register.slot
      register.role = role
    }
    return entries[0].register
  }

  // Control goes to `pc` too, from here or from where `path` was taken.
  arrive(pc, { stack, settled, live } = this) {
    if (!this.arrivals.has(pc)) this.arrivals.set(pc, [])
    this.arrivals.get(pc).push({ stack: [...stack], settled, live })
  }

  stop() {
    this.live = false
  }

  // Goes on at `pc`, where every path that leads there meets, with the values all of them have. The
  // others are left over from statements: the value of a condition is made one before this.
  meet(pc) {
    const { stack, settled, live } = this
    const all = [...(this.arrivals.get(pc) ?? []), { stack, settled, live }]
    const reached = all.filter((path) => path.live)
    const paths = reached.length ? reached : all
    const [first] = paths
    const differs = first.stack.findIndex((entry, index) =>
      paths.some((path) => path.stack[index] !== entry),
    )
    this.live = first.live
    this.stack = first.stack.slice(0, differs < 0 ? undefined : differs)
    const cut = paths.some((path) => path.stack.length > this.stack.length)
    this.settled = cut
      ? this.stack.length
      : Math.max(...paths.map((path) => path.settled))
  }

  // What is on the stack is left over from earlier statements.
  settle() {
    this.settled = this.stack.length
  }

  // The value a `return` gives, or null when nothing was computed for it.
  returned() {
    return this.stack.length > this.settled ? this.pop() : null
  }
}
