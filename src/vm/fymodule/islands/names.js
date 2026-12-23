import { declaresName } from '../host-names/host-names.js'

// What a name means where an island's interpreter reads it: the innermost function around the
// interpreter that declares it decides. The interpreter's own names are its locals; the owner's
// (the function holding the bytecode) are the machine's storage; the program's outer function's
// are helpers where its prelude proves them, else host names, as are every other function's and
// the free names.

/**
 * The names of `island` (a `findIslands` record) in a program whose outer function is `top` with
 * `helpers` (`readPrelude`): `resolve(name)` gives `{ kind: 'local' }`, `{ kind: 'own' }`,
 * `{ kind: 'helper', meaning }` or `{ kind: 'host' }`.
 */
export class IslandNames {
  constructor(island, top, helpers) {
    this.island = island
    this.top = top
    this.helpers = helpers
    this.functions = island.functions.slice(1).reverse()
    // The functions from the owner outward: the owner's own code sees no name its interpreter
    // declares.
    this.fromOwner = this.functions.slice(this.functions.indexOf(island.owner))
    this.known = new Map()
    this.knownFromOwner = new Map()
  }

  resolve(name) {
    return this.meaning(name, this.functions, this.known)
  }

  /** What `name` means in the owner's own code. */
  resolveInOwner(name) {
    return this.meaning(name, this.fromOwner, this.knownFromOwner)
  }

  meaning(name, functions, known) {
    if (known.has(name)) return known.get(name)
    const declarer = functions.find((fn) => declaresName(fn, name))
    let meaning = { kind: 'host' }
    if (declarer === this.island.interpreter) meaning = { kind: 'local' }
    else if (declarer === this.island.owner) meaning = { kind: 'own' }
    else if (declarer === this.top && this.helpers.has(name))
      meaning = { kind: 'helper', meaning: this.helpers.get(name) }
    known.set(name, meaning)
    return meaning
  }
}
