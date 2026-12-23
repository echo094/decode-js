import * as t from '@babel/types'
import {
  localCaptureRegisterSet,
  operationReads,
  registerName,
} from '../model/operations.js'

// A function's variables: each register written as one variable per web. A web is a register's
// definitions joined with every read they reach: two definitions reaching one read are one web,
// so a register the compiler reused for unrelated values becomes one variable per value. The webs
// are read from the control solver's reaching definitions, over every read of the function's
// cases (a read folded into its use or written as its literal has its own reaching definitions,
// which joining only merges). A register a closure captures stays one variable: the nested
// function reads the binding when it runs, which no reaching definition records.
//
// Names: the web holding the register's entry definition, when that value is read or the register
// is a parameter or the argument array, keeps the register's name; otherwise the first web the
// rendering names does. Every other web takes the name with `_2`, `_3`, ... in the order the
// rendering names them.

// The dispatch rendering's variables: one per register, every register declared.
export class RegisterVariables {
  constructor(functionId, registers) {
    this.functionId = functionId
    this.registers = [...registers].sort((left, right) => left - right)
  }

  read(pc, register) {
    return t.identifier(registerName(this.functionId, register))
  }

  write(pc, register) {
    return this.read(pc, register)
  }

  captured(register) {
    return this.read(null, register)
  }

  // Every variable named, `{ name, register, web }`, by register then web.
  named() {
    return this.registers.map((register) => ({
      name: registerName(this.functionId, register),
      register,
      web: 1,
    }))
  }
}

/**
 * A structured function's variables, one per web. `instructions` are the function's cases,
 * `reaching` the solver's reaching definitions (pc -> per-register set of definition ids),
 * `paramCount` the
 * parameters the function's head may bind (0 for the root and a host function).
 */
export class WebVariables {
  constructor(functionId, { instructions, reaching, paramCount }) {
    this.functionId = functionId
    this.reaching = reaching
    this.captures = localCaptureRegisterSet(instructions)
    this.parent = new Map()
    // The registers whose entry definition keeps the register's name: those whose entry value is
    // read, and the parameters the head lists, up to the last register read.
    this.entryNamed = new Set()
    let parameters = 0
    for (const register of this.captures)
      if (register < paramCount) parameters = Math.max(parameters, register + 1)
    for (const { pc, operation } of instructions) {
      const state = reaching.get(pc)
      if (!state) continue
      for (const register of operationReads(operation)) {
        if (register < paramCount)
          parameters = Math.max(parameters, register + 1)
        const ids = [...(state[register] ?? [])]
        if (ids.includes(`entry:${register}`)) this.entryNamed.add(register)
        for (const id of ids.slice(1)) this.union(register, ids[0], id)
      }
    }
    for (let register = 0; register < parameters; register++)
      this.entryNamed.add(register)
    this.byPc = new Map(instructions.map((item) => [item.pc, item]))
    this.retargets = new Map()
    // web root -> { name, register, web }; register -> the web numbers given
    this.webs = new Map()
    this.taken = new Map()
  }

  // Value planning's coalesced moves: a retained producer writes the last move's register, so its
  // definition is that move's.
  coalesce(copyProofs) {
    for (const { producerPc, movePc, destinationRegister } of copyProofs)
      if (this.byPc.get(movePc)?.operation.destination === destinationRegister)
        this.retargets.set(producerPc, movePc)
  }

  key(register, id) {
    return `${register}|${id}`
  }

  find(key) {
    let root = key
    while (this.parent.has(root)) root = this.parent.get(root)
    while (key !== root) {
      const next = this.parent.get(key)
      this.parent.set(key, root)
      key = next
    }
    return root
  }

  union(register, left, right) {
    const a = this.find(this.key(register, left))
    const b = this.find(this.key(register, right))
    if (a !== b) this.parent.set(b, a)
  }

  // The variable of `register`'s web holding definition `id`.
  variable(register, id) {
    if (this.captures.has(register)) return this.captured(register)
    const root = this.find(this.key(register, id))
    if (!this.webs.has(root)) {
      const taken = this.taken.get(register) ?? new Set()
      this.taken.set(register, taken)
      const entry = root === this.find(this.key(register, `entry:${register}`))
      let web = 1
      if (!entry && (this.entryNamed.has(register) || taken.has(1)))
        for (web = 2; taken.has(web); web++);
      taken.add(web)
      this.webs.set(root, {
        name: webName(this.functionId, register, web),
        register,
        web,
      })
    }
    return t.identifier(this.webs.get(root).name)
  }

  // A read of `register` at `pc`, or the value it holds on entering `pc` (a handler's entry).
  read(pc, register) {
    const [id] = this.reaching.get(pc)?.[register] ?? []
    return this.variable(register, id ?? `entry:${register}`)
  }

  // The write of `register` by the case at `pc`, whose definition is `definitionPc`'s (an object
  // literal's, written at its site); a retained producer's is its last coalesced move's.
  write(pc, register, definitionPc = pc) {
    return this.variable(
      register,
      String(this.retargets.get(pc) ?? definitionPc),
    )
  }

  // A register a closure captures: one variable, the register's name.
  captured(register) {
    const root = `captured|${register}`
    if (!this.webs.has(root))
      this.webs.set(root, {
        name: webName(this.functionId, register, 1),
        register,
        web: 1,
      })
    return t.identifier(this.webs.get(root).name)
  }

  // Every variable named, `{ name, register, web }`, by register then web.
  named() {
    return [...this.webs.values()].sort(
      (left, right) => left.register - right.register || left.web - right.web,
    )
  }
}

// The name of `register`'s web `web`: the register's name for the first, suffixed for the others.
function webName(functionId, register, web) {
  const base = registerName(functionId, register)
  return web === 1 ? base : `${base}_${web}`
}
