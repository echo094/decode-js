import * as t from '@babel/types'
import { hostOccurrences } from '../host-names/host-names.js'
import { NESTED, constant } from './values.js'
import { nodesUnder } from '../syntax/walks.js'

// An island's strings: its blobs (owner names holding a Uint16Array made from literal words) and
// its string sites, each decoding a slice of a blob with `String.fromCharCode` and caching it in
// an owner table by offset. The evaluator folds the decode; here the cache is proved transparent
// and each site becomes a register set to its string.

const literalWords = (nodes) =>
  nodes.every((a) => t.isNumericLiteral(a)) ? nodes.map((a) => a.value) : null

// The expressions the owner's statements run, in order: sequence items spread, declarators as
// assignments.
function ownerExpressions(owner) {
  const out = []
  const spread = (node) =>
    t.isSequenceExpression(node)
      ? node.expressions.forEach(spread)
      : out.push(node)
  const declared = (d) =>
    d.init && t.isIdentifier(d.id)
      ? [t.assignmentExpression('=', d.id, d.init)]
      : []
  for (const statement of owner.body.body) {
    if (t.isExpressionStatement(statement)) spread(statement.expression)
    if (t.isVariableDeclaration(statement))
      out.push(...statement.declarations.flatMap(declared))
  }
  return out
}

// The owner's data, followed in statement order: literal word arrays, Uint16Array blobs of them,
// a blob's buffer, a DataView over a buffer. A later write of a name forgets it.
class OwnerData {
  constructor(names) {
    this.names = names
    this.values = new Map()
  }

  builtin(callee, name) {
    if (!t.isIdentifier(callee)) return false
    const meaning = this.names.resolveInOwner(callee.name).meaning
    return meaning?.kind === 'builtin' && meaning.name === name
  }

  // The value of an expression, running the assignments nested in it.
  value(node) {
    if (
      t.isAssignmentExpression(node, { operator: '=' }) &&
      t.isIdentifier(node.left)
    ) {
      const v = this.value(node.right)
      if (v) this.values.set(node.left.name, v)
      else this.values.delete(node.left.name)
      return v
    }
    if (t.isIdentifier(node)) return this.values.get(node.name) ?? null
    if (t.isArrayExpression(node)) {
      const words = literalWords(node.elements)
      return words && { kind: 'words', words }
    }
    if (t.isMemberExpression(node)) return this.buffer(node)
    if (t.isNewExpression(node)) return this.construct(node)
    return null
  }

  // `<blob>.buffer`.
  buffer(node) {
    if (node.computed || !t.isIdentifier(node.property, { name: 'buffer' }))
      return null
    const blob = this.value(node.object)
    return blob?.kind === 'blob' ? { kind: 'buffer', words: blob.words } : null
  }

  // `new Uint16Array(<words>)` is a blob, `new DataView(<buffer>)` a view.
  construct(node) {
    if (node.arguments.length !== 1) return null
    const source = this.value(node.arguments[0])
    if (this.builtin(node.callee, 'Uint16Array') && source?.kind === 'words')
      return { kind: 'blob', words: source.words }
    if (this.builtin(node.callee, 'DataView') && source?.kind === 'buffer')
      return { kind: 'view', words: source.words }
    return null
  }

  // `(tmp = []).push(<literals>)`: tmp holds those words.
  push(node) {
    const callee = node.callee
    const fills =
      t.isMemberExpression(callee) &&
      t.isIdentifier(callee.property, { name: 'push' }) &&
      t.isAssignmentExpression(callee.object) &&
      t.isIdentifier(callee.object.left) &&
      t.isArrayExpression(callee.object.right) &&
      !callee.object.right.elements.length
    if (!fills) return false
    const words = literalWords(node.arguments)
    if (words)
      this.values.set(callee.object.left.name, { kind: 'words', words })
    else this.values.delete(callee.object.left.name)
    return true
  }

  run(expression) {
    if (t.isCallExpression(expression) && this.push(expression)) return
    this.value(expression)
  }
}

/**
 * The blobs and views of an island: `{ blobs, views }`, each a Map from owner name to the blob's
 * words. A blob is an owner name holding `new <Uint16Array>(<literal words>)` (an array literal,
 * or an array filled by `(tmp = []).push(<literals>)`); a view holds `new <DataView>(<blob>.buffer)`,
 * the buffer possibly through a name. `names` is the island's `IslandNames`.
 */
export function readBlobs(island, names) {
  const data = new OwnerData(names)
  for (const expression of ownerExpressions(island.owner)) data.run(expression)
  const blobs = new Map()
  const views = new Map()
  for (const [name, v] of data.values) {
    if (v.kind === 'blob') blobs.set(name, v.words)
    if (v.kind === 'view') views.set(name, v.words)
  }
  return { blobs, views }
}

// Whether `effect` reads or writes `table[key]`, the table an owner name and the key a constant.
const touches = (effect, table, key) =>
  effect?.object?.k === 'own' &&
  effect.object.name === table &&
  effect.key.k === 'const' &&
  effect.key.v === key

// The miss arm: register C set to a string, and `table[key]` written with that string.
function missArm(arm, table, key) {
  const register = arm.find((e) => e.op === 'register')
  const write = arm.find((e) => e.op === 'write')
  const string = register?.value
  const ok =
    arm.length === 2 &&
    string?.k === 'const' &&
    typeof string.v === 'string' &&
    touches(write, table, key) &&
    write.value === string
  return ok ? { register: register.index, string: string.v } : null
}

// The hit arm: `table[key]` read into register `index`.
function hitArm(arm, table, key, index) {
  const read = arm.find((e) => e.op === 'read')
  const register = arm.find((e) => e.op === 'register')
  return (
    arm.length === 2 &&
    touches(read, table, key) &&
    register?.index === index &&
    register.value === read.result
  )
}

// A string site: `read T[A]` followed by an `if` whose miss arm sets register C to a string and
// writes T[A] with it, and whose hit arm reads T[A] into register C.
function siteAt(effects, k) {
  const read = effects[k]
  const branch = effects[k + 1]
  const probes =
    read?.op === 'read' && read.object.k === 'own' && read.key.k === 'const'
  if (!probes || branch?.op !== 'if') return null
  const table = read.object.name
  const key = read.key.v
  const miss = missArm(branch.else, table, key)
  if (!miss || !hitArm(branch.then, table, key, miss.register)) return null
  return { table, key, ...miss, test: branch.test, probe: read.result }
}

// The test's value when the probe read gives `content`, or null when it stays unknown.
function testWith(test, probe, content) {
  const truthy = (v) => (v.k === 'const' ? { v: Boolean(v.v) } : null)
  const value = (v) => {
    if (v === probe || (v.k === 'val' && v.id === probe.id))
      return constant(content)
    if (v.k === 'const') return v
    if (v.k === 'cond') {
      const test = truthy(value(v.test))
      return test ? value(test.v ? v.a : v.b) : null
    }
    return null
  }
  const out = value(test)
  return out && truthy(out)
}

// Every reference to the table in the owner is inside the interpreter but its `{}` declarator.
function confined(island, table) {
  const inside = new Set(nodesUnder(island.interpreter))
  return hostOccurrences(island.owner, new Set([table])).every(
    ({ node, parent, key }) =>
      inside.has(node) ||
      (t.isVariableDeclarator(parent) &&
        key === 'id' &&
        t.isObjectExpression(parent.init) &&
        !parent.init.properties.length),
  )
}

/**
 * Folds the string sites of an island's evaluated instructions in place (`instructions` a Map
 * from PC to `{ effects }`): each site becomes `register C = "<string>"` where its cache is
 * proved transparent. Returns the count folded; a site not proved stays as it is.
 */
export function foldStringSites(island, instructions) {
  const sites = []
  // Every effect on an owner object, to prove a table is touched by its sites only.
  const uses = new Map()
  const visit = (effects) => {
    for (const [k, effect] of effects.entries()) {
      const site = siteAt(effects, k)
      if (site) sites.push({ ...site, effects, at: k })
      if (effect.object?.k === 'own')
        uses.set(effect.object.name, (uses.get(effect.object.name) ?? 0) + 1)
      for (const key of NESTED) if (effect[key]) visit(effect[key])
    }
  }
  for (const { effects } of instructions.values()) if (effects) visit(effects)
  return foldProved(island, sites, uses)
}

function foldProved(island, sites, uses) {
  const contents = new Map()
  for (const s of sites) {
    const id = `${s.table}\u0000${s.key}`
    if (!contents.has(id)) contents.set(id, new Set())
    contents.get(id).add(s.string)
  }
  const tables = new Set(sites.map((s) => s.table))
  // A site touches its table three times: the probe, the hit's read and the miss's write.
  const count = (table) => sites.filter((s) => s.table === table).length
  const ok = new Map(
    [...tables].map((table) => [
      table,
      confined(island, table) && uses.get(table) === 3 * count(table),
    ]),
  )
  let folded = 0
  // Fold from the last site of each list, so earlier indexes stay valid.
  for (const s of [...sites].reverse()) {
    if (!ok.get(s.table)) continue
    const possible = [undefined, ...contents.get(`${s.table}\u0000${s.key}`)]
    const exact = possible.every((content) => {
      const hits = testWith(s.test, s.probe, content)
      if (!hits) return false
      return !hits.v || content === s.string
    })
    if (!exact) continue
    s.effects.splice(s.at, 2, {
      op: 'register',
      index: s.register,
      value: constant(s.string),
    })
    folded++
  }
  return folded
}
