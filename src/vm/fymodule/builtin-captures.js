import * as t from '@babel/types'
import { declaresName, hostOccurrences } from './host-names/host-names.js'
import { isWrite } from './host-names/writes.js'
import { readPrelude } from './islands/prelude.js'
import {
  dropUnusedSlotVariable,
  isSlotVariable,
} from './slot-arrays/slot-arrays.js'
import { childNodes, identifierNames } from './syntax/walks.js'

// After vm-switch: the built-ins an outer function captures into the variables its slot array was
// recovered as, recovered as variables of their own. A capture is a write `X = V` in the outer
// function's own code, `X` a slot variable it declares, `V` a member chain with literal keys off
// the global object the prelude proves, or `C["bind"](C)` with `C` a captured
// `Function.prototype.call`. A read of `X` is determined by the capture when it stands later in the
// same statement list with no write of `X` between, and no nested function writes `X`; the slot
// recovery proved that nothing but these names reaches the slot. The capture becomes
// `var <name> = V;` where it stood, evaluated at the same moment, and each determined read the
// name. The write of `X` goes when nothing but determined reads can see it.

// A literal key of a member: `o["k"]` or `o.k`.
function literalKey(member) {
  if (member.computed)
    return t.isStringLiteral(member.property) ? member.property.value : null
  return t.isIdentifier(member.property) ? member.property.name : null
}

// The functions no other function encloses.
function outerFunctions(ast) {
  const found = []
  t.traverseFast(ast.program, (node) => {
    if (!t.isFunction(node)) return undefined
    if (t.isBlockStatement(node.body)) found.push(node)
    return t.traverseFast.skip
  })
  return found
}

// Whether a `break` or `continue` under `item` leaves it: one outside a nested function whose
// target (its label, or else the loop or switch around it) is not inside `item`.
function jumpsOut(item) {
  let out = false
  const staysIn = (jump, { labels, loop, breakable }) => {
    if (jump.label) return labels.has(jump.label.name)
    return t.isBreakStatement(jump) ? breakable : loop
  }
  const visit = (node, around) => {
    if (out || (t.isFunction(node) && node !== item)) return
    if (t.isBreakStatement(node) || t.isContinueStatement(node)) {
      if (!staysIn(node, around)) out = true
      return
    }
    const loop = around.loop || t.isLoop(node)
    const breakable = around.breakable || loop || t.isSwitchStatement(node)
    const labels = t.isLabeledStatement(node)
      ? new Set([...around.labels, node.label.name])
      : around.labels
    for (const child of childNodes(node))
      visit(child, { labels, loop, breakable })
  }
  visit(item, { labels: new Set(), loop: false, breakable: false })
  return out
}

// A maker of names new in the program, each from a base: a built-in's path, a function's name.
export function freshNames(ast) {
  const taken = identifierNames(ast)
  return (base) => {
    let name = base.replace(/[^\w$]/g, '_').replace(/^(?=\d)/, '_')
    for (let index = 2; taken.has(name); index++)
      name = `${base.replace(/[^\w$]/g, '_')}_${index}`
    taken.add(name)
    return name
  }
}

// The items an expression statement evaluates in order: its sequence's, or its one expression.
function itemsOf(statement) {
  const { expression } = statement
  return t.isSequenceExpression(expression)
    ? expression.expressions
    : [expression]
}

// Writes each read of the capture `record` as its variable.
function nameReads({ name, reads }) {
  for (const { node, parent, field } of reads) {
    const siblings = parent[field]
    if (Array.isArray(siblings))
      siblings[siblings.indexOf(node)] = t.identifier(name)
    else parent[field] = t.identifier(name)
  }
}

// The statements that stand for `statement`, which holds the captures `records`: each capture its
// own `var <name> = V;`, followed by the slot variable's write where it is kept, the items between
// two captures one statement. `ids` are the declared identifiers, by record.
function statementsAround(statement, records, ids) {
  const out = []
  let pending = []
  const flush = () => {
    if (pending.length === 1) out.push(t.expressionStatement(pending[0]))
    if (pending.length > 1)
      out.push(t.expressionStatement(t.sequenceExpression(pending)))
    pending = []
  }
  for (const item of itemsOf(statement)) {
    const record = records.find((r) => r.item === item)
    if (!record) {
      pending.push(item)
      continue
    }
    flush()
    const declarator = t.variableDeclarator(ids.get(record), item.right)
    out.push(t.variableDeclaration('var', [declarator]))
    if (record.keep)
      pending.push(
        t.assignmentExpression('=', item.left, t.identifier(record.name)),
      )
  }
  flush()
  return out
}

class OuterFunction {
  constructor(top, fresh) {
    this.top = top
    this.fresh = fresh
    const helpers = readPrelude(top)
    this.holders = new Set(
      [...helpers]
        .filter(([, meaning]) => meaning.kind === 'global-object')
        .map(([name]) => name),
    )
    // The holder occurrences that are the outer function's own binding.
    this.holderReads = new Set(
      hostOccurrences(top, this.holders).map(({ node }) => node),
    )
    this.variables = this.slotVariables()
    this.records = []
  }

  // The slot variables the outer function declares (the slot recovery's record): a Map from each
  // name to its `slotVariable` record. A name the function's own scope or its body block declares
  // (a `var`, or a `let` the slot program's backend writes at the body's top) is the function's.
  slotVariables() {
    const names = new Set()
    t.traverseFast(this.top.body, (node) => {
      if (t.isVariableDeclarator(node) && isSlotVariable(node.id))
        names.add(node.id.name)
    })
    return new Map(
      [...names]
        .filter(
          (name) =>
            declaresName(this.top, name) || declaresName(this.top.body, name),
        )
        .map((name) => [name, this.slotVariable(name)]),
    )
  }

  // A slot variable's occurrences, a Map from each identifier to `{ name, write, inFunction,
  // parent, field }`, and whether a nested function writes or reads it.
  slotVariable(name) {
    const occurrences = new Map()
    let nestedWrite = false
    let nestedRead = false
    for (const found of hostOccurrences(this.top, new Set([name]))) {
      const { node, parent, key, inFunction } = found
      if (t.isVariableDeclarator(parent) && key === 'id') continue
      const write = isWrite(found)
      occurrences.set(node, { name, write, inFunction, parent, field: key })
      if (inFunction && write) nestedWrite = true
      if (inFunction && !write) nestedRead = true
    }
    return { occurrences, nestedWrite, nestedRead }
  }

  // The occurrence record of a slot variable, or undefined.
  member(node) {
    if (!t.isIdentifier(node)) return undefined
    return this.variables.get(node.name)?.occurrences.get(node)
  }

  // The built-in `V` names when written: `{ kind: 'builtin', name }` or `{ kind: 'bound', name }`.
  captured(value, live) {
    return this.builtinPath(value) ?? this.boundCapture(value, live)
  }

  // A member chain with literal keys off the proved global object: the built-in it reads.
  builtinPath(value) {
    const keys = []
    let node = value
    while (t.isMemberExpression(node)) {
      const key = literalKey(node)
      if (key === null) return null
      keys.unshift(key)
      node = node.object
    }
    const global =
      t.isIdentifier(node) &&
      this.holderReads.has(node) &&
      this.holders.has(node.name)
    return keys.length && global
      ? { kind: 'builtin', name: keys.join('.') }
      : null
  }

  // `C["bind"](C)`, both reads of one determined capture of `Function.prototype.call`.
  boundCapture(value, live) {
    if (
      !t.isCallExpression(value) ||
      value.arguments.length !== 1 ||
      !t.isMemberExpression(value.callee) ||
      literalKey(value.callee) !== 'bind'
    )
      return null
    const reads = [value.callee.object, value.arguments[0]]
    const found = reads.map((node) => this.member(node))
    if (found.some((occurrence) => !occurrence)) return null
    const names = found.map(({ name }) => name)
    const record = names[0] === names[1] && live.get(names[0])
    const determined = record?.reads.map(({ node }) => node) ?? []
    const call =
      record?.value.kind === 'builtin' &&
      record.value.name === 'Function.prototype.call'
    return call && reads.every((read) => determined.includes(read))
      ? { kind: 'bound', name: 'Function.prototype.call' }
      : null
  }

  // The slot variable occurrences under `node`, each with its record.
  membersIn(node) {
    const found = []
    t.traverseFast(node, (child) => {
      const member = this.member(child)
      if (member) found.push({ node: child, ...member })
    })
    return found
  }

  // Walks the statement lists of the outer function's own code. `inTry`: the list lies in a try
  // statement's block, handler or finalizer, where a throw may reach code that reads a variable.
  walk(node, inTry) {
    if (t.isFunction(node) && node !== this.top) return
    const lists = []
    if (t.isBlockStatement(node)) lists.push(node.body)
    if (t.isSwitchCase(node)) lists.push(node.consequent)
    for (const list of lists) this.list(list, inTry)
    const below = inTry || t.isTryStatement(node)
    for (const child of childNodes(node)) this.walk(child, below)
  }

  list(statements, inTry) {
    const outermost = statements === this.top.body.body
    const live = new Map()
    for (const statement of statements) {
      const items = t.isExpressionStatement(statement)
        ? itemsOf(statement)
        : [statement]
      for (const item of items)
        this.item(item, { live, statement, list: statements, inTry })
    }
    for (const record of live.values()) if (!outermost) record.keep = true
  }

  item(item, place) {
    const { live } = place
    const top =
      t.isAssignmentExpression(item, { operator: '=' }) &&
      this.member(item.left)?.write
        ? this.member(item.left)
        : null
    const members = this.membersIn(item)
    const writes = new Set(
      members
        .filter((m) => m.write && !(top && m.node === item.left))
        .map((m) => m.name),
    )
    for (const m of members) {
      if (m.write) continue
      const record = live.get(m.name)
      if (!record) continue
      if (m.inFunction || writes.has(m.name)) record.keep = true
      else record.reads.push(m)
    }
    for (const name of writes) {
      const record = live.get(name)
      if (record) record.keep = true
      live.delete(name)
    }
    if (top) {
      const name = top.name
      const previous = live.get(name)
      if (previous) previous.ended = true
      live.delete(name)
      const variable = this.variables.get(top.name)
      const value = !variable.nestedWrite && this.captured(item.right, live)
      if (value)
        live.set(name, {
          ...place,
          item,
          value,
          reads: [],
          keep: place.inTry || variable.nestedRead,
          ended: false,
        })
      if (value) this.records.push(live.get(name))
    }
    // A jump out of the list may reach a read the walk does not see.
    if (jumpsOut(item)) for (const record of live.values()) record.keep = true
  }

  // Rewrites each capture some determined read uses: its reads, then each statement holding one.
  // Returns the variables made and the counts.
  recover() {
    const recovered = this.records.filter((record) => record.reads.length)
    for (const record of recovered) {
      const { kind, name } = record.value
      record.name = this.fresh(kind === 'bound' ? `bound_${name}` : name)
      nameReads(record)
    }
    const ids = new Map(
      recovered.map((record) => [record, t.identifier(record.name)]),
    )
    for (const [statement, records] of Map.groupBy(
      recovered,
      (record) => record.statement,
    )) {
      const { list } = records[0]
      const written = statementsAround(statement, records, ids)
      list.splice(list.indexOf(statement), 1, ...written)
    }
    // A slot variable nothing reads or writes any longer is no longer declared.
    const dropped = recovered.filter((record) => !record.keep)
    for (const { item } of dropped)
      dropUnusedSlotVariable(this.top, item.left.name)
    return {
      captures: [...ids].map(([record, id]) => ({ id, meaning: record.value })),
      census: {
        captures: recovered.length,
        reads: recovered.reduce((sum, { reads }) => sum + reads.length, 0),
        dropped: dropped.length,
        kept: recovered.length - dropped.length,
      },
    }
  }
}

/**
 * Recovers, in place, the built-ins each outer function of `ast` captures into its slot variables. Returns `{ captures, census }`: `captures` one `{ id, meaning }` per variable made, `id`
 * its declarator's identifier and `meaning` `{ kind: 'builtin', name }` (a global's dotted path)
 * or `{ kind: 'bound', name: 'Function.prototype.call' }`; `census` the captures recovered, the
 * reads written as their variable, and the slot variables' writes dropped and kept.
 */
export function recoverBuiltinCaptures(ast) {
  const fresh = freshNames(ast)
  const captures = []
  const census = { captures: 0, reads: 0, dropped: 0, kept: 0 }
  for (const top of outerFunctions(ast)) {
    const outer = new OuterFunction(top, fresh)
    if (!outer.holders.size || !outer.variables.size) continue
    outer.walk(top.body, false)
    const result = outer.recover()
    captures.push(...result.captures)
    for (const key of Object.keys(census)) census[key] += result.census[key]
  }
  return { captures, census }
}
