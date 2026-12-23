import * as t from '@babel/types'
import { declines } from '../decline.js'
import { isSwitchedLoop } from './dispatcher/slot-switch.js'
import { childNodes } from './syntax/walks.js'

// The flow graph `splitTemporaryWebs` reads a function by: one node per use or definition of a
// candidate, in evaluation order, through structured statements, each `try` block's nodes into its
// `catch`, and a switched loop as one node holding no candidate. A path may be added where the
// program has none, never removed: an extra path only joins webs.

const { decline } = declines('fymodule-frontend')

// The tree identifier a candidate's occurrence stands for: the tag marks the candidates' occurrences.
const ORIGIN = 'fymoduleWebOrigin'
export const originOf = (node) => node?.extra?.[ORIGIN]

export function tag(node) {
  node.extra = { ...node.extra, [ORIGIN]: node }
}

export function untag(node) {
  if (!node.extra || !(ORIGIN in node.extra)) return
  const rest = { ...node.extra }
  delete rest[ORIGIN]
  if (Object.keys(rest).length) node.extra = rest
  else delete node.extra
}

// One node per event: a use or a definition of a candidate at one place in evaluation order.
class FlowGraph {
  constructor() {
    this.events = []
    this.successors = []
  }

  node(event = null) {
    this.events.push(event)
    this.successors.push([])
    return this.events.length - 1
  }

  edge(from, to) {
    this.successors[from].push(to)
  }
}

// Builds a function's flow graph. A path may be added where the program has none; never removed:
// an extra path only joins webs.
export class FlowBuilder {
  constructor(names) {
    this.names = names
    this.graph = new FlowGraph()
    this.entry = this.graph.node()
    this.frontier = [this.entry]
    // The nodes of each enclosing `try` block, each an edge to its `catch`.
    this.handlers = []
    // The enclosing jump targets: `{ labels, loop, breaks, next }`.
    this.targets = []
  }

  connect(from, to) {
    for (const node of from) this.graph.edge(node, to)
  }

  // A node after the frontier; it may throw into the enclosing `catch`.
  point(event = null) {
    const id = this.graph.node(event)
    this.connect(this.frontier, id)
    this.frontier = [id]
    this.handlers.at(-1)?.push(id)
    return id
  }

  // A node nothing reaches yet, that may throw into the enclosing `catch`.
  join() {
    const id = this.graph.node()
    this.handlers.at(-1)?.push(id)
    return id
  }

  goTo(id) {
    this.connect(this.frontier, id)
    this.frontier = []
  }

  event(node, def) {
    const origin = originOf(node)
    if (origin && t.isIdentifier(node) && this.names.has(origin.name))
      this.point({ origin, name: origin.name, def })
  }

  // Runs `make` from the current frontier; afterwards the frontier also holds the path that skips
  // it.
  optional(make) {
    const skip = this.frontier
    make()
    this.frontier = [...skip, ...this.frontier]
  }

  expression(node) {
    if (!node || t.isFunction(node)) return
    if (t.isIdentifier(node)) return this.event(node, false)
    if (t.isAssignmentExpression(node)) return this.assignment(node)
    if (t.isUpdateExpression(node)) {
      this.expression(node.argument)
      if (t.isIdentifier(node.argument)) this.event(node.argument, true)
      return
    }
    if (t.isLogicalExpression(node)) {
      this.expression(node.left)
      return this.optional(() => this.expression(node.right))
    }
    if (t.isConditionalExpression(node)) {
      this.expression(node.test)
      const alternate = this.frontier
      this.expression(node.consequent)
      const consequent = this.frontier
      this.frontier = alternate
      this.expression(node.alternate)
      this.frontier = [...consequent, ...this.frontier]
      return
    }
    if (t.isOptionalMemberExpression(node) || t.isOptionalCallExpression(node))
      return this.optional(() => this.children(node))
    if (t.isClass(node)) decline('webs-construct', 'A class in the function')
    this.children(node)
  }

  children(node) {
    for (const child of childNodes(node)) this.expression(child)
  }

  assignment(node) {
    const { left, right, operator } = node
    if (t.isIdentifier(left)) {
      if (operator !== '=') this.event(left, false)
      this.expression(right)
      return this.event(left, true)
    }
    this.expression(left)
    this.expression(right)
  }

  statements(list) {
    for (const statement of list) this.statement(statement)
  }

  statement(node) {
    switch (node.type) {
      case 'ExpressionStatement':
        return this.expression(node.expression)
      case 'VariableDeclaration':
        for (const declarator of node.declarations)
          if (declarator.init) {
            this.expression(declarator.init)
            this.event(declarator.id, true)
          }
        return
      case 'EmptyStatement':
      case 'DebuggerStatement':
      case 'FunctionDeclaration':
        return
      case 'BlockStatement':
        return this.statements(node.body)
      case 'IfStatement': {
        this.expression(node.test)
        const alternate = this.frontier
        this.statement(node.consequent)
        const consequent = this.frontier
        this.frontier = alternate
        if (node.alternate) this.statement(node.alternate)
        this.frontier = [...consequent, ...this.frontier]
        return
      }
      case 'ReturnStatement':
        this.expression(node.argument)
        this.frontier = []
        return
      case 'ThrowStatement':
        // The argument's last node, or the node before it, is in the enclosing `try`'s list.
        this.expression(node.argument)
        this.frontier = []
        return
      case 'LabeledStatement':
        return this.labeled(node, new Set())
      case 'BreakStatement':
      case 'ContinueStatement':
        return this.jump(node)
      case 'TryStatement':
        return this.tryStatement(node)
      case 'SwitchStatement':
        return this.switchStatement(node, new Set())
      default:
        if (isSwitchedLoop(node)) return this.switchedLoop()
        if (t.isLoop(node)) return this.loop(node, new Set())
        return decline('webs-construct', `A ${node.type} in the function`)
    }
  }

  labeled(node, labels) {
    const inner = new Set([...labels, node.label.name])
    const body = node.body
    if (t.isLabeledStatement(body)) return this.labeled(body, inner)
    if (isSwitchedLoop(body)) return this.switchedLoop()
    if (t.isLoop(body)) return this.loop(body, inner)
    if (t.isSwitchStatement(body)) return this.switchStatement(body, inner)
    const target = { labels: inner, loop: false, breaks: [], next: null }
    this.targets.push(target)
    this.statement(body)
    this.targets.pop()
    this.frontier = [...this.frontier, ...target.breaks]
  }

  jump(node) {
    const label = node.label?.name
    const isBreak = t.isBreakStatement(node)
    const target = this.targets.findLast((candidate) => {
      if (label) return candidate.labels.has(label)
      return candidate.loop || (isBreak && candidate.switch)
    })
    if (!target)
      decline('webs-construct', 'A jump to no target in the function')
    if (isBreak) target.breaks.push(...this.frontier)
    else this.connect(this.frontier, target.next)
    this.frontier = []
  }

  // A loop's body under its target: `continue` goes to `next`.
  body(node, labels, next) {
    const target = { labels, loop: true, breaks: [], next }
    this.targets.push(target)
    this.statement(node.body)
    this.targets.pop()
    return target.breaks
  }

  loop(node, labels) {
    if (t.isWhileStatement(node)) {
      const head = this.point()
      this.expression(node.test)
      const exits = this.frontier
      const breaks = this.body(node, labels, head)
      this.goTo(head)
      this.frontier = [...exits, ...breaks]
      return
    }
    if (t.isDoWhileStatement(node)) {
      const head = this.point()
      const test = this.join()
      const breaks = this.body(node, labels, test)
      this.goTo(test)
      this.frontier = [test]
      this.expression(node.test)
      this.connect(this.frontier, head)
      this.frontier = [...this.frontier, ...breaks]
      return
    }
    if (t.isForStatement(node)) {
      if (t.isVariableDeclaration(node.init)) this.statement(node.init)
      else this.expression(node.init)
      const head = this.point()
      this.expression(node.test)
      const exits = node.test ? this.frontier : []
      const update = this.join()
      const breaks = this.body(node, labels, update)
      this.goTo(update)
      this.frontier = [update]
      this.expression(node.update)
      this.goTo(head)
      this.frontier = [...exits, ...breaks]
      return
    }
    if (t.isForInStatement(node)) {
      this.expression(node.right)
      const head = this.point()
      const left = t.isVariableDeclaration(node.left)
        ? node.left.declarations[0].id
        : node.left
      if (t.isIdentifier(left)) this.event(left, true)
      else this.expression(left)
      const breaks = this.body(node, labels, head)
      this.goTo(head)
      this.frontier = [head, ...breaks]
      return
    }
    decline('webs-construct', `A ${node.type} in the function`)
  }

  switchStatement(node, labels) {
    this.expression(node.discriminant)
    // The tests run in order until one matches; `default` is taken after the last.
    const entries = []
    for (const switchCase of node.cases)
      if (switchCase.test) {
        this.expression(switchCase.test)
        entries.push([switchCase, this.frontier])
      }
    const unmatched = this.frontier
    const target = { labels, loop: false, switch: true, breaks: [], next: null }
    this.targets.push(target)
    let fallthrough = []
    const hasDefault = node.cases.some((switchCase) => !switchCase.test)
    for (const switchCase of node.cases) {
      const entry = switchCase.test
        ? entries.find(([found]) => found === switchCase)[1]
        : unmatched
      this.frontier = [...fallthrough, ...entry]
      this.statements(switchCase.consequent)
      fallthrough = this.frontier
    }
    this.targets.pop()
    this.frontier = [
      ...fallthrough,
      ...(hasDefault ? [] : unmatched),
      ...target.breaks,
    ]
  }

  tryStatement(node) {
    if (node.finalizer) decline('webs-construct', 'A try with a finally')
    const thrown = []
    this.handlers.push(thrown)
    this.point()
    this.statement(node.block)
    this.handlers.pop()
    const completed = this.frontier
    this.frontier = thrown
    this.statement(node.handler.body)
    this.frontier = [...completed, ...this.frontier]
  }

  // A switched loop is one node that may go wherever the loop could, holding no candidate (the
  // split keeps the variables it names).
  switchedLoop() {
    const id = this.point()
    for (const target of this.targets) {
      target.breaks.push(id)
      if (target.next !== null) this.graph.edge(id, target.next)
    }
  }
}

// Union-find over the origins and each name's entry.
class Webs {
  constructor() {
    this.parent = new Map()
  }

  find(item) {
    if (!this.parent.has(item)) this.parent.set(item, item)
    let root = item
    while (this.parent.get(root) !== root) root = this.parent.get(root)
    this.parent.set(item, root)
    return root
  }

  union(a, b) {
    const ra = this.find(a)
    const rb = this.find(b)
    if (ra !== rb) this.parent.set(ra, rb)
  }
}

// Joins each use with the definitions that reach it, walking back from the use; a node an earlier
// walk for the same name passed joins that walk's web, which already holds what lies behind it.
export function joinWebs(graph, entry, entries) {
  const predecessors = graph.successors.map(() => [])
  graph.successors.forEach((successors, from) =>
    successors.forEach((to) => predecessors[to].push(from)),
  )
  const webs = new Webs()
  const passed = new Map()
  graph.events.forEach((event, node) => {
    if (!event) return
    webs.find(event.origin)
    if (event.def) return
    const { name, origin } = event
    if (!passed.has(name)) passed.set(name, new Map())
    const seen = passed.get(name)
    const stack = [...predecessors[node]]
    while (stack.length) {
      const at = stack.pop()
      const found = graph.events[at]
      if (found?.def && found.name === name) {
        webs.union(origin, found.origin)
        continue
      }
      if (at === entry) {
        webs.union(origin, entries.get(name))
        continue
      }
      if (seen.has(at)) {
        webs.union(origin, seen.get(at))
        continue
      }
      seen.set(at, origin)
      stack.push(...predecessors[at])
    }
  })
  return webs
}
