import * as t from '@babel/types'
import { declines } from '../decline.js'
import { dynamicScope, hostOccurrences } from './host-names/host-names.js'
import { isSwitchedLoop } from './dispatcher/slot-switch.js'
import { FlowBuilder, joinWebs, originOf, tag, untag } from './web-flow.js'
import {
  childNodes,
  contextNodes,
  identifierNames,
  nodesUnder,
  ownDeclarations,
} from './syntax/walks.js'

// After the slot program: one allocator laid out the program's named locals and its three-address
// temporaries together, so a host variable holds unrelated values in turn. Each variable no nested
// function reaches is split into one variable per web: the definitions and uses that reaching
// definitions join. The backend's variables (the program driver's record) are one per web already
// and are left out. A switched loop the slot program left (its refusal keeps its input whole) is
// one node of the flow, and the variables it names are kept.

const { decline, accepted, refused } = declines('fymodule-frontend')

const lineOf = (node) =>
  node?.loc ? `${node.loc.start.line}:${node.loc.start.column}` : null

// The positions an occurrence of a candidate may take: a read, or a definition the flow graph
// follows. Any other (a pattern, a logical assignment) leaves the variable as it is.
function followed({ parent, key, outer }) {
  if (t.isAssignmentExpression(parent) && key === 'left')
    return [
      '=',
      '+=',
      '-=',
      '*=',
      '/=',
      '%=',
      '**=',
      '<<=',
      '>>=',
      '>>>=',
      '&=',
      '|=',
      '^=',
    ].includes(parent.operator)
  if (
    t.isPattern(parent) ||
    t.isRestElement(parent) ||
    (t.isObjectProperty(parent) && t.isObjectPattern(outer?.parent))
  )
    return false
  if (t.isFunctionDeclaration(parent) && key === 'id') return false
  if (t.isForOfStatement(parent) && key === 'left') return false
  return true
}

// The names a function declares by `var` in its own code, with their declarators' identifiers.
const varDeclarators = (fn) =>
  ownDeclarations(fn.body)
    .filter(({ kind }) => kind === 'var')
    .flatMap((declaration) =>
      declaration.declarations
        .filter(({ id }) => t.isIdentifier(id))
        .map((declarator) => ({ declarator, declaration })),
    )

// Whether an identifier named in `names` lies under `node`.
const mentions = (node, names) =>
  nodesUnder(node).some(
    (child) => t.isIdentifier(child) && names.has(child.name),
  )

// The `let` declarators of the function's body itself whose names nothing can read before their
// declaration runs: no earlier statement of the body and no initializer of the declaration mentions
// them. Such a name's scope is the function's, as a `var`'s is, and it holds `undefined` from its
// declaration on, as a `var` does from the start.
function letDeclarators(fn) {
  const found = []
  const statements = fn.body.body
  statements.forEach((statement, index) => {
    if (!t.isVariableDeclaration(statement, { kind: 'let' })) return
    if (!statement.declarations.every(({ id }) => t.isIdentifier(id))) return
    const names = new Set(statement.declarations.map(({ id }) => id.name))
    if (statements.slice(0, index).some((before) => mentions(before, names)))
      return
    if (
      statement.declarations.some(({ init }) => init && mentions(init, names))
    )
      return
    for (const declarator of statement.declarations)
      found.push({ declarator, declaration: statement })
  })
  return found
}

// The declarators of the function's candidates: its `var`s and its body's `let`s.
const ownDeclarators = (fn) => [...varDeclarators(fn), ...letDeclarators(fn)]

// Whether the function's own code reads `arguments`, which aliases its simple parameters.
const readsArguments = (fn) =>
  contextNodes(fn.body).some((node) =>
    t.isIdentifier(node, { name: 'arguments' }),
  )

// A function's variables the webs may split, each name with its occurrences.
function candidatesOf(fn, switchedStates, excluded) {
  if (dynamicScope(fn))
    decline('webs-dynamic-scope', 'A direct eval or with reads its names')
  const names = new Set()
  const params = fn.params.every((param) => t.isIdentifier(param))
  if (params && !readsArguments(fn))
    for (const param of fn.params) names.add(param.name)
  for (const { declarator } of ownDeclarators(fn)) names.add(declarator.id.name)
  for (const name of switchedStates) names.delete(name)
  for (const name of excluded) names.delete(name)
  const byName = new Map([...names].map((name) => [name, []]))
  for (const found of hostOccurrences(fn, names))
    byName.get(found.node.name).push(found)
  const occurrences = new Map()
  for (const [name, list] of byName)
    if (list.every((found) => !found.inFunction && followed(found)))
      occurrences.set(name, list)
  return occurrences
}

class FunctionWebs {
  constructor(fn, functions) {
    this.fn = fn
    this.functions = functions
    this.occurrences = new Map()
    this.loops = []
  }

  // Splits each candidate's webs; returns `{ variables, webs }`, the variables split and the new
  // names made.
  split() {
    const names = new Set(this.occurrences.keys())
    // A switched loop keeps the variables it names as they are.
    for (const loop of this.loops)
      t.traverseFast(loop, (node) => {
        const origin = originOf(node)
        if (origin && t.isIdentifier(node)) names.delete(origin.name)
      })
    if (!names.size) return { variables: 0, webs: 0 }
    const builder = new FlowBuilder(names)
    builder.statements(this.fn.body.body)
    const entries = new Map([...names].map((name) => [name, { entry: name }]))
    const webs = joinWebs(builder.graph, builder.entry, entries)
    const taken = identifierNames(this.fn)
    // A param's own identifier is its entry's definition.
    for (const name of names)
      for (const { node, parent, key } of this.occurrences.get(name))
        if (t.isFunction(parent) && key === 'params')
          webs.union(node, entries.get(name))
    // The webs some use reads.
    const read = new Set()
    for (const event of builder.graph.events)
      if (event && !event.def) read.add(webs.find(event.origin))
    const made = []
    let variables = 0
    for (const name of names) {
      const renamed = this.rename(name, webs, entries.get(name), taken, read)
      if (renamed.length) variables++
      made.push(...renamed.map((fresh) => ({ name, fresh })))
    }
    this.declare(made)
    return { variables, webs: made.length }
  }

  // Names each web of `name` but one anew; returns the new names. The web the function's start
  // reaches keeps the name, or else the first a use reads in tree order. A web no use reads is a
  // web like the others and gets a name of its own, so that no name holds two unrelated values;
  // when no use reads any web, the variable stays as it is.
  rename(name, webs, entry, taken, read) {
    const list = this.occurrences.get(name)
    const entryRoot = webs.find(entry)
    const groups = new Map()
    for (const { node } of list) {
      if (!webs.parent.has(node)) continue
      const root = webs.find(node)
      if (!groups.has(root)) groups.set(root, [])
      groups.get(root).push(node)
    }
    const kept = groups.has(entryRoot)
      ? entryRoot
      : [...groups.keys()].find((root) => read.has(root))
    if (!kept) return []
    const fresh = []
    for (const [root, nodes] of groups) {
      if (root === kept) continue
      let index = 2
      while (taken.has(`${name}_${index}`)) index++
      const next = `${name}_${index}`
      taken.add(next)
      fresh.push(next)
      for (const node of nodes) node.name = next
    }
    return fresh
  }

  // Declares each name an occurrence holds that no declarator or param declares any longer: beside
  // its variable's first declarator, or at the function's start.
  declare(made) {
    const declarators = ownDeclarators(this.fn)
    const declared = new Set(
      declarators.map(({ declarator }) => declarator.id.name),
    )
    for (const param of this.fn.params)
      if (t.isIdentifier(param)) declared.add(param.name)
    const first = new Map()
    for (const found of declarators)
      if (!first.has(found.declarator.id.name))
        first.set(found.declarator.id.name, found)
    // The original of each name: its first declarator, which a renamed write may have taken.
    const originals = new Map()
    for (const [name, list] of this.occurrences) {
      const own = list.find(
        ({ parent, key }) => t.isVariableDeclarator(parent) && key === 'id',
      )
      if (own) originals.set(name, { declarator: own.parent, id: own.node })
    }
    const needed = [
      ...[...this.occurrences.keys()]
        .filter((name) =>
          this.occurrences.get(name).some(({ node }) => node.name === name),
        )
        .map((name) => ({ name, fresh: name })),
      ...made,
    ]
    const atStart = []
    const last = new Map()
    for (const { name, fresh } of needed) {
      if (declared.has(fresh)) continue
      const id = t.identifier(fresh)
      const original = originals.get(name)
      if (original && original.id.extra?.fymoduleSlot)
        id.extra = { fymoduleSlot: original.id.extra.fymoduleSlot }
      const declarator = t.variableDeclarator(id)
      const beside = first.get(original?.id.name ?? name)
      if (beside && !t.isForInStatement(this.parentOf(beside.declaration))) {
        // After the declarators already added beside it, in the order the names were made.
        const list = beside.declaration.declarations
        const after = last.get(beside.declarator) ?? beside.declarator
        list.splice(list.indexOf(after) + 1, 0, declarator)
        last.set(beside.declarator, declarator)
      } else atStart.push(declarator)
      declared.add(fresh)
    }
    if (atStart.length)
      this.fn.body.body.unshift(t.variableDeclaration('var', atStart))
  }

  parentOf(target) {
    let found = null
    t.traverseFast(this.fn.body, (node) => {
      if (found) return
      if (childNodes(node).includes(target)) found = node
    })
    return found
  }
}

// The walk over the program: each function's candidates and switched loops tagged; then each
// function's webs split.
class WebSplit {
  // `excluded`, the names of the backend's variables.
  constructor(excluded) {
    this.excluded = excluded
    this.census = { variables: 0, webs: 0, refusals: [] }
    this.tagged = []
    this.hosts = []
  }

  refuse(error, node) {
    const record = refused(error, {
      fallback: 'unexpected-exception',
      owners: ['fymodule-frontend', 'vm-switch'],
    })
    this.census.refusals.push({ ...record.diagnostic, line: lineOf(node) })
  }

  tag(node) {
    tag(node)
    this.tagged.push(node)
  }

  // The function's candidates and its switched loops, tagged; null when the function is refused.
  prepare(fn, functions) {
    const host = new FunctionWebs(fn, functions)
    t.traverseFast(fn.body, (node) => {
      if (isSwitchedLoop(node)) host.loops.push(node)
    })
    const states = host.loops
      .map((loop) => loop.extra.fymoduleSwitched.state)
      .filter((state) => t.isIdentifier(state))
      .map((state) => state.name)
    try {
      host.occurrences = accepted(
        candidatesOf(fn, states, this.excluded),
      ).result
    } catch (error) {
      this.refuse(error, fn)
      return null
    }
    for (const list of host.occurrences.values())
      for (const { node } of list) this.tag(node)
    this.hosts.push(host)
    return host
  }

  visit(node, functions) {
    if (t.isFunction(node)) {
      functions = [...functions, node]
      if (t.isBlockStatement(node.body)) this.prepare(node, functions)
    }
    for (const child of childNodes(node)) this.visit(child, functions)
  }

  run(ast) {
    this.visit(ast.program, [ast.program])
    for (const host of this.hosts) {
      try {
        const { variables, webs } = accepted(host.split()).result
        this.census.variables += variables
        this.census.webs += webs
      } catch (error) {
        this.refuse(error, host.fn)
      }
    }
    for (const node of this.tagged) untag(node)
    return this.census
  }
}

/**
 * Splits, in place, each variable of each function of `ast` that no nested function reaches into
 * one variable per web, the names in `excluded` (the backend's variables) and those a switched
 * loop names apart. Returns the census: `variables` split, `webs` (the new names made),
 * `refusals` (each `{ code, message, line }`, per function).
 */
export function splitTemporaryWebs(ast, excluded = new Set()) {
  return new WebSplit(excluded).run(ast)
}
