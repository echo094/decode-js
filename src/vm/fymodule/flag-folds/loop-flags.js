import * as t from '@babel/types'
import { hostOccurrences } from '../host-names/host-names.js'
import { isDeclaration, isWrite } from '../host-names/writes.js'
import {
  CaseEdges,
  UNKNOWN,
  after,
  constantWrite,
  freshPc,
  isReset,
  occurrences,
  partsOf,
} from './region-edges.js'
import { nodesUnder } from '../syntax/walks.js'

// The flattening writes a `for` loop's update as a first-pass flag at the head of the loop's test:
// `F && update, F = 1, test`. The update runs on every pass but the first, which is the edge the
// loop is entered by. Over a region model, F's constant value is followed along every edge; where
// each edge into an operation opening with the flag carries a known value, the flag is folded:
// the update moves onto the edges that carry 1, ahead of the jump, and the test runs alone. F's
// writes are dropped only where nothing else reads F; otherwise they stay as they are.

// A write of a constant, `target = literal` or `target = void 0`, and the node it writes.
function constantReset(part) {
  if (!t.isAssignmentExpression(part, { operator: '=' })) return null
  const value = part.right
  const constant =
    t.isLiteral(value) ||
    (t.isUnaryExpression(value, { operator: 'void' }) &&
      t.isNumericLiteral(value.argument))
  return constant ? part.left : null
}

// The name an update steps, when it is a plain counter step on an identifier and nothing else:
// `x++`, `x--`, `x += n`, `x -= n`, or the same step spelled `x = x + n`, `x = x - n`, with a
// literal `n`; null otherwise.
function counterStep(update) {
  const literalStep = (operator, right) =>
    ['+=', '-='].includes(operator) && t.isNumericLiteral(right)
  const spelledOut = (left, right) =>
    t.isIdentifier(left) &&
    t.isBinaryExpression(right) &&
    ['+', '-'].includes(right.operator) &&
    t.isIdentifier(right.left, { name: left.name }) &&
    t.isNumericLiteral(right.right)
  const nameOf = (target) => (t.isIdentifier(target) ? target.name : null)
  if (t.isUpdateExpression(update)) return nameOf(update.argument)
  if (!t.isAssignmentExpression(update)) return null
  const { operator, left, right } = update
  const steps =
    literalStep(operator, right) ||
    (operator === '=' && spelledOut(left, right))
  return steps ? nameOf(left) : null
}

// The flag a case opens with, `{ name, update, at }`, or null: `F && update` then `F = 1`, where the
// update neither reads nor writes F. Before it may come constant resets of names the update does
// not touch, when the update is a plain counter step: the update moves ahead of them unchanged.
function openingFlag(operation) {
  const parts = partsOf(operation)
  let at = 0
  while (at < parts.length && constantReset(parts[at])) at++
  const [first, second] = parts.slice(at)
  if (
    !t.isLogicalExpression(first, { operator: '&&' }) ||
    !t.isIdentifier(first.left)
  )
    return null
  const { name } = first.left
  if (constantWrite(second, name) !== 1) return null
  if (occurrences(first.right, name).length) return null
  if (at > 0) {
    const counter = counterStep(first.right)
    const resets = parts.slice(0, at).map(constantReset)
    if (
      !counter ||
      resets.some(
        (target) => !t.isIdentifier(target) && !t.isMemberExpression(target),
      ) ||
      resets.some(
        (target) =>
          (t.isIdentifier(target) && [counter, name].includes(target.name)) ||
          (t.isMemberExpression(target) &&
            occurrences(target, counter).length +
              occurrences(target, name).length >
              0),
      )
    )
      return null
  }
  return { name, update: first.right, test: first }
}

// Removes the parts a predicate selects from a case: statements, or a sequence's expressions.
// Returns true when a block is left empty: it runs nothing and leaves the model.
function removeParts(item, remove) {
  const { operation } = item
  const keep = (expressions) => expressions.filter((part) => !remove(part))
  const rebuild = (expressions) =>
    expressions.length === 1
      ? expressions[0]
      : t.sequenceExpression(expressions)
  if (operation.kind === 'js-block') {
    operation.statements = operation.statements.flatMap((statement) => {
      if (!t.isExpressionStatement(statement)) return [statement]
      const parts = t.isSequenceExpression(statement.expression)
        ? statement.expression.expressions
        : [statement.expression]
      const kept = keep(parts)
      return kept.length ? [t.expressionStatement(rebuild(kept))] : []
    })
    return operation.statements.length === 0
  }
  if (operation.kind === 'assign') {
    const node = operation.value.node
    if (t.isSequenceExpression(node))
      operation.value.node = rebuild(keep(node.expressions))
  }
  return false
}

// Removes the emptied cases, each edge into one going on to the case after it: an operation's
// target (a jump's, a branch's, a handler setup's), a `nextPc`, the function's start and every
// closure of the model entering it there.
function dropEmptied(model, cases, fn, emptied) {
  const pcs = new Set([...emptied].map(({ pc }) => pc))
  const byPc = new Map(cases.map((item) => [item.pc, item]))
  const onward = (pc) => {
    let next = pc
    while (pcs.has(next)) next = byPc.get(next).nextPc
    return next
  }
  for (const item of cases) {
    const { operation } = item
    if (pcs.has(operation.target)) operation.target = onward(operation.target)
    if (pcs.has(item.nextPc)) item.nextPc = onward(item.nextPc)
  }
  const start = onward(fn.startPc)
  if (start !== fn.startPc)
    for (const { operation } of [
      ...model.instructionsByFunction.values(),
    ].flat())
      if (operation.kind === 'closure' && operation.entry === fn.startPc)
        operation.entry = start
  fn.startPc = start
  const kept = cases.filter((item) => !pcs.has(item.pc))
  cases.splice(0, cases.length, ...kept)
}

// One region model's flag folding: per flag name, prove each head's incoming values, fold the heads
// proved, then drop the name's writes when nothing else reads it.
class LoopFlags {
  constructor(model, host, loop, functionId) {
    this.model = model
    this.fn = model.functions.functions.find(({ id }) => id === functionId)
    this.cases = model.instructionsByFunction.get(this.fn.id)
    this.byPc = new Map(this.cases.map((item) => [item.pc, item]))
    this.edges = new CaseEdges(this.fn, this.cases)
    this.host = host
    this.loop = loop
    this.emptied = new Set()
    this.folded = 0
    this.kept = 0
  }

  run() {
    const heads = this.cases
      .map((item) => ({ item, flag: openingFlag(item.operation) }))
      .filter(({ flag }) => flag)
    for (const name of new Set(heads.map(({ flag }) => flag.name)))
      this.foldName(
        name,
        heads.filter(({ flag }) => flag.name === name),
      )
    dropEmptied(this.model, this.cases, this.fn, this.emptied)
    return { folded: this.folded, kept: this.kept }
  }

  foldName(name, heads) {
    const found = hostOccurrences(this.host, new Set([name]))
    // A nested function writing F could change it between any two cases.
    if (
      found.some((occurrence) => occurrence.inFunction && isWrite(occurrence))
    ) {
      this.kept += heads.length
      return
    }
    const before = this.edges.valuesBefore({ name })
    const plans = heads.map((head) => this.plan(head, name, before))
    for (const plan of plans)
      if (plan.proved) this.fold(plan)
      else this.kept++
    if (plans.every(({ proved }) => proved) && this.onlyFlagReads(found, name))
      this.dropWrites(name)
  }

  // The case the head's edges reach: the first of the resets it is entered from alone, as the slot
  // program writes a state's leading slot resets as cases of their own, when the update is a
  // counter step none of them writes (it moves ahead of them, as ahead of a case's own resets);
  // otherwise the head.
  entry(item, flag, name) {
    const counter = counterStep(flag.update)
    if (!counter) return item
    const resets = this.edges.resetsBefore(item, (from) =>
      isReset(from, { names: [name, counter] }),
    )
    return resets[0] ?? item
  }

  // Each edge into the head's entry with F's value on it; proved when every value is 0 or 1.
  plan({ item, flag }, name, before) {
    const entry = this.entry(item, flag, name)
    const edges = this.edges.edgesInto(entry.pc).map((edge) => ({
      ...edge,
      value: edge.from
        ? after(edge.from.operation, { name }, before.get(edge.from.pc))
        : UNKNOWN,
    }))
    const proved = edges.every(({ value }) => value === 0 || value === 1)
    return { item, flag, entry, edges, proved }
  }

  // One block running the update, then a jump back to the head's entry, as every chain ends; every
  // edge that carries 1 goes to it, so the loop's back edges join where the source's update
  // stands. The head keeps the rest.
  fold({ item, flag, entry, edges }) {
    const back = edges.filter(({ value }) => value === 1)
    if (back.length) {
      const pc = freshPc(this.cases)
      const jumpPc = pc + 1
      this.add({
        pc,
        nextPc: jumpPc,
        operation: {
          kind: 'js-block',
          statements: [t.expressionStatement(t.cloneNode(flag.update, true))],
        },
      })
      this.add({
        pc: jumpPc,
        nextPc: jumpPc + 1,
        operation: { kind: 'jump', target: entry.pc },
      })
      for (const edge of back) {
        const added = edge.retarget(pc)
        if (added) this.byPc.set(added.pc, added)
      }
    }
    if (removeParts(item, (part) => part === flag.test)) this.emptied.add(item)
    this.folded++
  }

  add(item) {
    this.cases.push(item)
    this.byPc.set(item.pc, item)
  }

  // Every read of F in the host is a flag test inside the loop, outside nested functions, and the
  // folded model reads F nowhere.
  onlyFlagReads(found, name) {
    const inside = new Set(nodesUnder(this.loop))
    const hostReads = found
      .filter(
        (occurrence) => !isWrite(occurrence) && !isDeclaration(occurrence),
      )
      .every(
        ({ node, parent, key, inFunction }) =>
          !inFunction &&
          inside.has(node) &&
          t.isLogicalExpression(parent, { operator: '&&' }) &&
          key === 'left',
      )
    const modelReads = this.cases.some(({ operation }) =>
      partsOf(operation).some((part) =>
        occurrences(part, name).some(
          (occurrence) => !isWrite(occurrence) && !isDeclaration(occurrence),
        ),
      ),
    )
    return hostReads && !modelReads
  }

  dropWrites(name) {
    for (const item of this.cases)
      if (removeParts(item, (part) => constantWrite(part, name) !== null))
        this.emptied.add(item)
  }
}

/**
 * Folds the first-pass flags of a region model in place and returns `{ folded, kept }`, counts of
 * flag heads. `host` is the function holding the loop and `loop` the loop node: F's writes are
 * dropped only when every read of F in the host is a flag test inside the loop, outside any nested
 * function, and every flag test of F in the model was folded. `functionId` is the model's
 * function read, the first by default.
 */
export function foldLoopFlags(
  model,
  host,
  loop,
  functionId = model.functions.functions[0].id,
) {
  const result = new LoopFlags(model, host, loop, functionId).run()
  model.instructionCount = [...model.instructionsByFunction.values()].reduce(
    (sum, cases) => sum + cases.length,
    0,
  )
  return result
}
