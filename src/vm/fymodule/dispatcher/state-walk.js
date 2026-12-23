import * as t from '@babel/types'
import { evaluateConstant } from './constant-value.js'
import { decline, stateOccurrences } from './dispatcher.js'
import { specializeState } from './specialize.js'
import { outerStatements } from './statement-forms.js'
import { childNodes } from '../syntax/walks.js'
import { declaresLexically } from '../host-names/host-names.js'

// The walk of a flattened loop's states, shared by the lowerings that model one: each state's
// statements in order, from the initial state, carrying the pending state; a write to the state
// sets where the pass goes, and the pass ends at a `break` of the dispatcher's switch or at the
// end of the cases, then goes there: a jump to that state's entry, or to the loop's one exit for
// `void 0`. A conditional write branches where it is written, so its test runs where the source
// runs it. A `break` of a label around the loop goes to that exit only where that label ends
// where the loop ends. The walk lays out control (jumps, branches, the host's `return` and
// `throw`); how a run of statements, a value, a temporary and the exit become cases is its
// sink's:
//
//   sink.nextPc            the pc the next case takes
//   sink.emit(operation)   lays out one case, returns its pc
//   sink.run(statements)   lays out a run of statements that hold no transfer
//   sink.value(node)       lays out a host expression's evaluation, returns its register
//   sink.temporary()       a fresh register
//   sink.exit()            lays out the loop's one exit, returns its pc

// Where a chain starts: its pc once laid out.
class Label {
  constructor() {
    this.pc = null
  }
}

// The statements of `list` from `index` on, then the position `next`.
class Cursor {
  constructor(list, index, next, ids) {
    this.list = list
    this.index = index
    this.next = next
    if (!ids.has(list)) ids.set(list, ids.size)
    this.key = `${ids.get(list)}:${index}${next ? `/${next.key}` : ''}`
  }
}

function blockList(node) {
  if (!node) return []
  if (!t.isBlockStatement(node)) return [node]
  if (declaresLexically(node.body))
    decline(
      'lexical-in-transfer',
      'A block that transfers declares a lexical name',
    )
  return node.body
}

const LOOPS = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchStatement',
])

export class StateWalk {
  constructor(dispatcher, exitLabels, sink) {
    this.dispatcher = dispatcher
    this.exitLabels = exitLabels
    this.sink = sink
    this.jobs = []
    this.memo = new Map()
    this.states = new Map()
    this.targets = []
    this.ids = new Map()
    // The state writes of the statements being lowered, and the lists normalized from them.
    this.writes = new Set()
    this.normalized = new WeakMap()
  }

  cursor(list, index, next) {
    return new Cursor(list, index, next, this.ids)
  }

  jumpTo(label, operation) {
    this.targets.push({ operation, label })
    return this.sink.emit(operation)
  }

  label(cursor, pending) {
    const key = `${cursor.key}|${String(pending)}`
    if (!this.memo.has(key)) {
      const label = new Label()
      this.memo.set(key, label)
      this.jobs.push({ cursor, pending, label })
    }
    return this.memo.get(key)
  }

  // The dispatcher's one exit, its loop's end: every `void 0` write and every break of a label
  // that ends where the loop ends goes there, so the region has one exit as the loop has.
  exitLabel() {
    if (!this.exit) {
      this.exit = new Label()
      this.jobs.push({ exit: true, label: this.exit })
    }
    return this.exit
  }

  stateLabel(value) {
    if (!this.states.has(value)) {
      const label = new Label()
      this.states.set(value, label)
      this.jobs.push({ state: value, label })
    }
    return this.states.get(value)
  }

  // The state's writes in its statements; a read, or a use inside a function, refuses.
  collectWrites(statements) {
    const block = t.blockStatement(statements)
    for (const { parent, key, inFunction } of stateOccurrences(
      block,
      this.dispatcher.state,
    )) {
      if (inFunction)
        decline('state-captured', 'The state is used inside a nested function')
      if (
        !t.isAssignmentExpression(parent, { operator: '=' }) ||
        key !== 'left'
      )
        decline('state-read', 'A case reads the state')
      this.writes.add(parent)
    }
  }

  // Whether a statement holds a transfer of this loop: a state write, a `break` of the
  // dispatcher's switch, or a `break` of a label around the loop; a case-level `return` or `throw`
  // is one by itself.
  transfers(statement) {
    if (t.isReturnStatement(statement) || t.isThrowStatement(statement))
      return true
    let found = false
    const visit = (node, depth, labels) => {
      if (found || t.isFunction(node)) return
      if (t.isAssignmentExpression(node) && this.writes.has(node)) found = true
      if (t.isBreakStatement(node))
        found = node.label ? !labels.has(node.label.name) : depth === 0
      if (
        t.isContinueStatement(node) &&
        (node.label ? !labels.has(node.label.name) : depth === 0)
      )
        decline(
          'continue-in-case',
          'A case continues the dispatcher loop or one around it',
        )
      const below = depth + (LOOPS.has(node.type) ? 1 : 0)
      const inner = t.isLabeledStatement(node)
        ? new Set([...labels, node.label.name])
        : labels
      for (const child of childNodes(node)) visit(child, below, inner)
    }
    visit(statement, 0, new Set())
    return found
  }

  // Walks every state reached from the initial one; returns the entry's pc.
  build() {
    const entry = this.stateLabel(this.dispatcher.initial)
    while (this.jobs.length) {
      const job = this.jobs.shift()
      if (job.exit) job.label.pc = this.sink.exit()
      else if ('state' in job) this.lowerState(job)
      else this.chain(job.cursor, job.pending, job.label)
    }
    for (const { operation, label } of this.targets) operation.target = label.pc
    return entry.pc
  }

  lowerState({ state, label }) {
    const statements = specializeState(this.dispatcher, state)
    this.collectWrites(statements)
    this.chain(this.cursor(statements, 0, null), state, label)
  }

  // Lays out the statements from `cursor` on, starting at `label`, until a transfer ends them.
  chain(start, startPending, label) {
    label.pc = this.sink.nextPc
    let cursor = start
    let pending = startPending
    while (cursor) {
      if (cursor.index >= cursor.list.length) {
        if (!cursor.next) return this.transfer(pending)
        cursor = cursor.next
        const key = `${cursor.key}|${String(pending)}`
        if (this.memo.has(key))
          return this.jumpTo(this.memo.get(key), { kind: 'jump' })
        const joined = new Label()
        joined.pc = this.sink.nextPc
        this.memo.set(key, joined)
        continue
      }
      const { list, index } = cursor
      let end = index
      while (end < list.length && !this.transfers(list[end])) end++
      if (end > index) {
        this.sink.run(list.slice(index, end))
        cursor = this.cursor(list, end, cursor.next)
        continue
      }
      const after = this.cursor(list, index + 1, cursor.next)
      const next = this.statement(list[index], after, pending)
      if (!next) return
      ;({ cursor, pending } = next)
    }
  }

  transfer(pending) {
    if (pending === undefined)
      return this.jumpTo(this.exitLabel(), { kind: 'jump' })
    return this.jumpTo(this.stateLabel(pending), { kind: 'jump' })
  }

  // A synthetic list, made once per source node so the continuations after it are shared.
  synthetic(node, make) {
    if (!this.normalized.has(node)) this.normalized.set(node, make())
    return this.normalized.get(node)
  }

  stateWrite(value) {
    const write = t.assignmentExpression(
      '=',
      t.cloneNode(this.dispatcher.state, true),
      value,
    )
    this.writes.add(write)
    return t.expressionStatement(write)
  }

  // Lowers one transfer-bearing statement; returns where the chain continues, or null.
  statement(node, after, pending) {
    if (t.isExpressionStatement(node))
      return this.expressionStatement(node, after, pending)
    if (t.isIfStatement(node)) {
      const condition = this.sink.value(node.test)
      const alternate = node.alternate
        ? this.cursor(blockList(node.alternate), 0, after)
        : after
      this.jumpTo(this.label(alternate, pending), {
        kind: 'branch',
        condition,
        when: 'false',
      })
      return {
        cursor: this.cursor(blockList(node.consequent), 0, after),
        pending,
      }
    }
    if (t.isBlockStatement(node))
      return { cursor: this.cursor(blockList(node), 0, after), pending }
    if (t.isBreakStatement(node)) {
      // A label no statement of the case holds is around the loop: breaking it leaves the loop
      // for where the loop's own end goes, when nothing lies between the two ends.
      if (node.label) {
        if (!this.exitLabels.has(node.label.name))
          decline(
            'host-label-exit',
            `break ${node.label.name} lands past code after the loop`,
          )
        this.jumpTo(this.exitLabel(), { kind: 'jump' })
      } else this.transfer(pending)
      return null
    }
    if (t.isReturnStatement(node) || t.isThrowStatement(node)) {
      const source = this.sink.value(
        node.argument ?? t.unaryExpression('void', t.numericLiteral(0)),
      )
      this.sink.emit({
        kind: t.isReturnStatement(node) ? 'return' : 'throw',
        source,
      })
      return null
    }
    return decline(
      `transfer-in-${node.type}`,
      `A transfer sits inside a ${node.type}`,
    )
  }

  expressionStatement(node, after, pending) {
    const expression = node.expression
    if (this.writes.has(expression))
      return this.stateValue(expression.right, after, pending)
    // The outer form alone: its items stay as the flattening wrote them, for the flag fold to read.
    const list = this.synthetic(node, () =>
      t.isSequenceExpression(expression) ||
      t.isConditionalExpression(expression) ||
      t.isLogicalExpression(expression, { operator: '&&' }) ||
      t.isLogicalExpression(expression, { operator: '||' })
        ? outerStatements(expression)
        : null,
    )
    if (!list)
      decline('state-write-position', 'A state write sits inside an expression')
    return { cursor: this.cursor(list, 0, after), pending }
  }

  // The state's new value: a constant, `void 0`, a conditional, a sequence, or an entry dispatch.
  stateValue(value, after, pending) {
    const constant = evaluateConstant(value)
    if (constant) {
      if (constant.value !== undefined && typeof constant.value !== 'number')
        decline('state-value', 'The state is set to a non-number')
      return { cursor: after, pending: constant.value }
    }
    if (t.isConditionalExpression(value)) {
      const condition = this.sink.value(value.test)
      const [consequent, alternate] = this.synthetic(value, () => [
        [this.stateWrite(value.consequent)],
        [this.stateWrite(value.alternate)],
      ])
      this.jumpTo(this.label(this.cursor(alternate, 0, after), pending), {
        kind: 'branch',
        condition,
        when: 'false',
      })
      return { cursor: this.cursor(consequent, 0, after), pending }
    }
    if (t.isSequenceExpression(value)) {
      const list = this.synthetic(value, () => [
        ...value.expressions
          .slice(0, -1)
          .map((item) => t.expressionStatement(item)),
        this.stateWrite(value.expressions.at(-1)),
      ])
      return { cursor: this.cursor(list, 0, after), pending }
    }
    if (t.isLogicalExpression(value, { operator: '||' }))
      return this.entryDispatch(value, after, pending)
    return decline(
      'state-value',
      'The state is set to a value no dispatcher reads',
    )
  }

  // `[t0, ..., tk][index] || default`: the index selects a target; a missing or falsy one, the
  // default. The index is a number (`p - K`), so `===` against each position is the array's own
  // lookup.
  entryDispatch(value, after, pending) {
    const table = value.left
    if (
      !t.isMemberExpression(table) ||
      !table.computed ||
      !t.isArrayExpression(table.object) ||
      !t.isBinaryExpression(table.property, { operator: '-' })
    )
      decline(
        'state-value',
        'The state is set by a logical expression no dispatcher reads',
      )
    const targets = table.object.elements.map((element) => {
      const target = element && evaluateConstant(element)
      if (!target || typeof target.value !== 'number')
        decline('entry-table', 'An entry table holds a non-number')
      return target.value
    })
    const selector = this.sink.value(table.property)
    targets.forEach((target, index) => {
      if (!target) return
      const position = this.sink.temporary()
      this.sink.emit({
        kind: 'assign',
        destination: position,
        value: { kind: 'literal', value: index },
      })
      const condition = this.sink.temporary()
      this.sink.emit({
        kind: 'assign',
        destination: condition,
        value: {
          kind: 'binary',
          operator: '===',
          left: selector,
          right: position,
        },
      })
      this.jumpTo(this.label(after, target), {
        kind: 'branch',
        condition,
        when: 'true',
      })
    })
    return this.stateValue(value.right, after, pending)
  }
}
