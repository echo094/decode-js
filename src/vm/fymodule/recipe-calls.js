import * as t from '@babel/types'
import { CallForms } from './call-forms.js'
import {
  alwaysBefore,
  chainWrites,
  entryParts,
  entryValue,
  knownEntries,
  valueUnused,
  writesOf,
  writtenValue,
} from './recipe-entries.js'
import { bodyStatement } from './string-tables.js'
import {
  Evaluation,
  attempt,
  attemptCall,
  functionValue,
} from './string-evaluator.js'
import { holderOf } from './held-functions.js'
import { memberRead, plainFunction } from './table-reads.js'
import { nodesUnder } from './syntax/walks.js'

// The calls of a recipe array's joiners, decided. A joiner is a plain function held by a name of
// the outer function written once, hot (it can read the array), whose free names are the outer
// function's; a call of it folds when its arguments, followed through names written once before
// the call to literals, proved entries and their members, give values with which its body,
// evaluated, returns a string. The body reads the array as the entries proved at the call: those
// the quiet prefix writes and those the call's own function writes always before it.

// The binding the value at `path` is written whole to (a declarator's name, or `name = …`'s), and
// the assignment when its own value is used too (`through`); or null.
function writtenTo(path) {
  const parent = path.parentPath
  let id = null
  if (parent.isVariableDeclarator() && path.key === 'init')
    id = parent.get('id')
  else if (
    parent.isAssignmentExpression({ operator: '=' }) &&
    path.key === 'right'
  )
    id = parent.get('left')
  if (!id?.isIdentifier()) return null
  const binding = id.scope.getBinding(id.node.name)
  if (!binding) return null
  const through =
    parent.isAssignmentExpression() && !valueUnused(parent) ? parent : null
  return { binding, through }
}

/**
 * One recipe array of the outer function `fn` (`recipe`, from `recipeArrays`), with the order
 * proof's `clear` (the quiet prefix's length) and `hot` bindings and `captures` naming the bound
 * `call` and `bind`.
 */
export class Recipe {
  constructor(fn, recipe, { clear, hot }, captures, constants) {
    this.fn = fn
    this.recipe = recipe
    this.clear = clear
    this.constants = constants
    this.forms = new CallForms(captures)
    this.fixed = new Set()
    this.partial = new Set()
    // The entry reads `R[N]` the current decision's chains read as a proved entry (member nodes).
    this.entryReads = []
    // Before the entries are known, the array reads as no entry: an item's chain may not read it.
    this.writes = []
    this.prefix = []
    this.entries = new Map()
    this.length = 0
    this.writes = recipe.writes.map((path) => ({
      path,
      index: path.node.left.property.value,
      value: entryValue(path, this.itemNames(path)),
    }))
    this.entries = knownEntries(this.writes)
    for (const value of this.entries.values()) this.fixed.add(value)
    this.length = Math.max(...this.writes.map((w) => w.index)) + 1
    this.prefix = this.writes.filter(
      (w) =>
        w.path.getFunctionParent()?.node === fn.node &&
        bodyStatement(fn, w.path).key < clear &&
        alwaysBefore(recipe.whole, w.path),
    )
    this.joiners = this.joinersOf(hot)
    this.globals = this.globalsOf()
  }

  /**
   * The calls pushing the known entries' items onto the fresh arrays their element writes write:
   * each ran, evaluated, changing nothing but its array.
   */
  entryPushes() {
    return this.writes
      .filter((w) => w.value && w.path.get('right').isIdentifier())
      .flatMap((w) => entryParts(w.path))
  }

  // The constants of the outer function known at `path`: written by a statement before it, in the
  // outer function, or in the quiet prefix, elsewhere (only code that can read the array runs it).
  constantsAt(path) {
    const own = path.getFunctionParent()?.node === this.fn.node
    const limit = own ? bodyStatement(this.fn, path).key : this.clear
    const names = new Map()
    for (const [name, c] of this.constants)
      if (c.at < limit) names.set(name, c.value)
    return names
  }

  // The values known at the element write `write` (a path): the constants, and each name its items
  // read followed through its one write before (a name that is neither is left out, so its
  // evaluation refuses).
  itemNames(write) {
    const names = this.constantsAt(write)
    for (const part of entryParts(write))
      part.traverse({
        Identifier: (id) => {
          if (!id.isReferencedIdentifier()) return
          const binding = id.scope.getBinding(id.node.name)
          if (binding?.scope === this.fn.scope && names.has(id.node.name))
            return
          names.delete(id.node.name)
          if (!binding || binding.kind === 'param') return
          const writes = writesOf(binding)
          if (writes.length !== 1 || !alwaysBefore(writes[0], id)) return
          const value = writtenValue(writes[0])
          const resolved = value?.node && this.resolve(value, new Set())
          if (resolved && !Array.isArray(resolved.value))
            names.set(id.node.name, resolved.value)
        },
      })
    return names
  }

  // The places whose function's writes, always before them, run before `path`: `path` itself, and,
  // while the function holding the place is an expression (its body runs only once the expression
  // has run), that expression in the function around it, out to the outer function. A function
  // declaration is made before its function's code runs: nothing it is placed after runs first.
  placesBefore(path) {
    const places = [path]
    for (let at = path.getFunctionParent(); at && at.node !== this.fn.node; ) {
      if (!at.isFunctionExpression() && !at.isArrowFunctionExpression()) break
      places.push(at)
      at = at.getFunctionParent()
    }
    return places
  }

  // The array as read at `path`: the proved entries, the rest holes; its length unknown.
  viewAt(path) {
    const view = new Array(this.length)
    const places = this.placesBefore(path)
    const proved = this.writes.filter(
      (w) =>
        this.prefix.includes(w) ||
        places.some(
          (at) =>
            w.path.getFunctionParent()?.node === at.getFunctionParent()?.node &&
            alwaysBefore(w.path, at),
        ),
    )
    for (const { index } of proved)
      if (this.entries.has(index)) view[index] = this.entries.get(index)
    this.fixed.add(view)
    this.partial.add(view)
    return view
  }

  // The joiner candidates: a Map from holder binding to `{ path, value }`.
  joinersOf(hot) {
    const out = new Map()
    this.fn.traverse({
      Function: (path) => {
        if (!plainFunction(path)) return
        const holder = holderOf(path)
        if (!holder || holder.scope !== this.fn.scope || !hot.has(holder))
          return
        const id = path.node.id
        if (id && id.name !== holder.identifier.name) return
        if (!this.freeNamesOuter(path)) return
        out.set(holder, { path, value: functionValue(path.node) })
      },
    })
    return out
  }

  // Whether every name the function `path` reads or writes is its own or the outer function's.
  freeNamesOuter(path) {
    let outer = true
    path.traverse({
      Identifier: (id) => {
        const binding = id.scope.getBinding(id.node.name)
        if (
          !binding ||
          !(id.isReferencedIdentifier() || id.isBindingIdentifier())
        )
          return
        if (binding.scope !== path.scope && binding.scope !== this.fn.scope)
          outer = false
      },
    })
    return outer
  }

  // The names every call's evaluation knows: the joiners.
  globalsOf() {
    const globals = new Map()
    for (const [holder, joiner] of this.joiners)
      globals.set(holder.identifier.name, joiner.value)
    return globals
  }

  // The parameter binding of a joiner the argument `key` of `call` (a path) is given to, `true`
  // when no parameter takes it, or null when the callee is no joiner.
  parameterOf(call, key) {
    const callee = call.get('callee')
    let name = callee
    if (callee.isSequenceExpression()) name = callee.get('expressions').at(-1)
    if (!name?.isIdentifier()) return null
    const joiner = this.joiners.get(call.scope.getBinding(name.node.name))
    if (!joiner) return null
    const param = joiner.path.node.params[key]
    return param ? joiner.path.scope.getOwnBinding(param.name) : true
  }

  // Whether the entry the expression at `path` gives reaches only member reads: through the names
  // it is written to (every mention of each, whatever else the name holds) and the parameters of
  // the joiners it is passed to. `seen`: the bindings already followed.
  confined(path, seen) {
    if (memberRead(path)) return true
    const written = writtenTo(path)
    let binding = written?.binding
    if (written?.through && !this.confined(written.through, seen)) return false
    if (!written) {
      if (path.listKey !== 'arguments' || !path.parentPath.isCallExpression())
        return false
      binding = this.parameterOf(path.parentPath, path.key)
      if (binding === true) return true
      if (!binding) return false
    }
    if (seen.has(binding)) return true
    seen.add(binding)
    return binding.referencePaths.every((r) => this.confined(r, seen))
  }

  /**
   * Leaves out the entries a read gives to anything but member reads (`R[N]`, `N` a literal): its
   * array may change. False when a read with another index does: any entry may.
   */
  confineEntries() {
    for (const read of this.recipe.reads) {
      if (this.confined(read, new Set())) continue
      if (!read.node.computed || !read.get('property').isNumericLiteral())
        return false
      this.entries.delete(read.node.property.value)
    }
    return true
  }

  // The value of the expression at `path`, its names followed to their one write before it, the
  // array read as at `path`; null when a name is none of those, or the value is an array no entry.
  // `pure`: the expression writes no name; `writes`: the assignments it writes names by when they
  // are `chainWrites`' (none when pure), else null, and `written` their bindings. Each binding
  // followed whose write's value has such writes goes into `used` with the bindings that value
  // writes (its write can go once nothing reads it, leaving those writes).
  resolve(path, used, depth = 0) {
    if (depth > 64) return null
    const names = new Map()
    let ok = true
    const visit = (id) => {
      if (names.has(id.node.name)) return
      const value = this.nameValue(id, used, depth)
      if (value) names.set(id.node.name, value.value)
      else ok = false
    }
    if (nodesUnder(path.node).some((node) => t.isFunction(node))) return null
    if (path.isIdentifier()) visit(path)
    else
      path.traverse({
        Identifier(id) {
          if (ok && id.isReferencedIdentifier()) visit(id)
        },
      })
    if (!ok) return null
    const evaluation = new Evaluation(names, {
      fixed: this.fixed,
      partial: this.partial,
    })
    const ran = attempt(evaluation, 'value', path.node)
    if (!ran) return null
    const value = ran.result
    if (Array.isArray(value) && !this.fixed.has(value)) return null
    const pure = evaluation.writes.size === 0
    let writes = pure ? [] : chainWrites(path.node)
    const written = (writes ?? []).map((a) =>
      path.scope.getBinding(a.left.name),
    )
    if (written.some((b) => !b)) writes = null
    return { value, pure, writes, written }
  }

  // The value of the name `id` reads (a path), or null.
  nameValue(id, used, depth) {
    const binding = id.scope.getBinding(id.node.name)
    if (!binding) return null
    if (binding === this.recipe.binding) {
      this.readArray = true
      const view = this.viewAt(id)
      const member = id.parentPath
      if (
        id.key === 'object' &&
        member.node.computed &&
        member.get('property').isNumericLiteral() &&
        view[member.node.property.value] !== undefined
      )
        this.entryReads.push(member.node)
      return { value: view }
    }
    const constants = this.constantsAt(id)
    if (binding.scope === this.fn.scope && constants.has(id.node.name))
      return { value: constants.get(id.node.name) }
    if (binding.kind === 'param') return null
    const writes = writesOf(binding)
    const value = writes.length === 1 && writtenValue(writes[0])
    if (!value?.node || !alwaysBefore(writes[0], id)) return null
    const resolved = this.resolve(value, used, depth + 1)
    if (resolved?.writes)
      for (const b of [binding, ...resolved.written]) used.add(b)
    return resolved
  }

  // The calls of the joiner candidates: each `{ form, joiner, within }`, `within` the candidates
  // holding the call (nodes).
  sites() {
    const candidates = new Set(
      [...this.joiners.values()].map((j) => j.path.node),
    )
    const out = []
    for (const [holder, joiner] of this.joiners)
      for (const mention of holder.referencePaths) {
        const form = this.forms.formOf(mention)
        if (form?.kind !== 'direct') continue
        const within = form.call
          .getAncestry()
          .filter((p) => candidates.has(p.node))
          .map((p) => p.node)
        out.push({ form, joiner, within })
      }
    return out
  }

  /**
   * The string the element read `path` (a member read) gives, its chain reading the array and its
   * own expression writing names only by `chainWrites`' assignments, with the bindings its chain
   * followed and wrote (`used`) and those assignments (`writes`), kept by its fold; or null.
   */
  decideRead(path) {
    this.readArray = false
    this.entryReads = []
    const used = new Set()
    const resolved = this.resolve(path, used)
    if (!resolved?.writes || !this.readArray) return null
    if (typeof resolved.value !== 'string') return null
    for (const b of resolved.written) used.add(b)
    return {
      value: resolved.value,
      used,
      writes: resolved.writes,
      reads: this.entryReads,
    }
  }

  /**
   * The string the joiner call `site` returns, its `this` and arguments not unkept, with the
   * bindings they followed and wrote (`used`) and their chain writes (`writes`), kept by its fold;
   * or null.
   */
  decide({ form, joiner }) {
    this.entryReads = []
    const call = form.call
    const args = call.get('arguments')
    if (args.some((a) => a.isSpreadElement())) return null
    const used = new Set()
    // The chain writes of `this` and the arguments, in the order they run, kept by the fold.
    const writes = []
    const resolveKept = (path) => {
      const resolved = this.resolve(path, used)
      if (!resolved?.writes) return null
      writes.push(...resolved.writes)
      for (const b of resolved.written) used.add(b)
      return resolved
    }
    const values = []
    for (const arg of args) {
      const resolved = resolveKept(arg)
      if (!resolved) return null
      values.push(resolved.value)
    }
    const globals = new Map([
      ...this.globals,
      ...this.constantsAt(call),
      [this.recipe.binding.identifier.name, this.viewAt(call)],
    ])
    const evaluation = new Evaluation(new Map(), {
      globals,
      fixed: this.fixed,
      partial: this.partial,
    })
    const ran = attemptCall(evaluation, joiner.value, values)
    return typeof ran?.result === 'string'
      ? { value: ran.result, used, writes, reads: this.entryReads }
      : null
  }
}
