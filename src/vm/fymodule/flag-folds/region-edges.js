import * as t from '@babel/types'
import {
  CONTINUING_EDGES,
  mayThrow,
  solveControl,
} from '../../switch/model/control.js'
import {
  LiteralReads,
  reachingDefinitionUses,
} from '../../switch/model/operations.js'
import { declaresName, hostOccurrences } from '../host-names/host-names.js'
import { isWrite } from '../host-names/writes.js'

// A variable's constant value along the edges of one function's cases (a loop's region model, or
// a frame of the slot program), shared by the folds that read it before the backend: what a case
// runs, the value a variable holds after a case, the values before every case by a forward pass
// over the backend's control edges (`solveControl`: every operation kind, and the handler routes a
// throw takes), and the edges into a case. The variable is a host name, `{ name }`, a register,
// `{ register }`, or an enclosing frame's register this function captures, `{ capture, written }`
// (`written` maps each `upvalue-write` of it to the number it writes, where it writes one).

export const UNKNOWN = Symbol('unknown')
// A value no case writes: a case `after` returns it from writes nowhere.
const UNTOUCHED = Symbol('untouched')

// The parts a case runs, in order: a block's statements, a sequence's expressions spread out.
export function partsOf(operation) {
  const spread = (node) =>
    t.isSequenceExpression(node) ? node.expressions : [node]
  if (operation.kind === 'js-block')
    return operation.statements.flatMap((statement) =>
      t.isExpressionStatement(statement)
        ? spread(statement.expression)
        : [statement],
    )
  if (operation.kind === 'assign' && operation.value.kind === 'expression')
    return spread(operation.value.node)
  return []
}

export const occurrences = (node, name) =>
  hostOccurrences(
    t.isStatement(node)
      ? t.blockStatement([node])
      : t.expressionStatement(node),
    new Set([name]),
  )

// `name = <number>` at the top of a part.
export function constantWrite(part, name) {
  return t.isAssignmentExpression(part, { operator: '=' }) &&
    t.isIdentifier(part.left, { name }) &&
    t.isNumericLiteral(part.right)
    ? part.right.value
    : null
}

// A number written to a name `host` declares: it runs no code.
const quietHostWrite = (part, host) =>
  t.isAssignmentExpression(part, { operator: '=' }) &&
  t.isIdentifier(part.left) &&
  t.isNumericLiteral(part.right) &&
  declaresName(host, part.left.name)

// A reset: a case that only writes constants and leaves `names` and `register` as they are. A
// block writing names, `x = <literal>` or `x = void <number>`, or a register assigned a literal or
// `undefined`: it runs no code and throws nothing.
export function isReset({ operation }, { names = [], register } = {}) {
  if (operation.kind === 'assign')
    return (
      ['literal', 'undefined'].includes(operation.value.kind) &&
      operation.destination !== register
    )
  if (operation.kind !== 'js-block') return false
  const parts = partsOf(operation)
  return (
    parts.length > 0 &&
    operation.statements.every((statement) =>
      t.isExpressionStatement(statement),
    ) &&
    parts.every(
      (part) =>
        t.isAssignmentExpression(part, { operator: '=' }) &&
        t.isIdentifier(part.left) &&
        !names.includes(part.left.name) &&
        (t.isLiteral(part.right) ||
          (t.isUnaryExpression(part.right, { operator: 'void' }) &&
            t.isNumericLiteral(part.right.argument))),
    )
  )
}

// The variable's value after a case, from its value before. A register: an `assign` of a number
// to it gives that number, any other write of it loses the value. A capture: an `upvalue-write` of
// it gives the number `written` records, or none; any operation that may run code loses it. A
// name: the last constant write among the case's parts; for a name of the host, the value is lost
// once any other write of the name occurs (a part, or a `host-write`); for a name `outerHost` does
// not declare, any function may write it: the value is lost once anything that could run code
// follows its write, so only another constant write of the name or a number written to a name of
// the host may follow, and an operation that may throw (and so run code) loses it.
export function after(operation, variable, value, outerHost = null) {
  if (variable.capture !== undefined)
    return afterCapture(operation, variable, value)
  if (variable.register !== undefined)
    return afterRegister(operation, variable, value)
  return afterName(operation, variable.name, value, outerHost)
}

// A capture is an outer variable: any function may write it, so code run loses its value.
function afterCapture(operation, { capture, written }, value) {
  if (operation.kind === 'upvalue-write' && operation.index === capture)
    return written.get(operation) ?? UNKNOWN
  return mayThrow(operation) ? UNKNOWN : value
}

function afterRegister(operation, { register }, value) {
  if (operation.destination !== register) return value
  const written = operation.kind === 'assign' ? operation.value : null
  return written?.kind === 'literal' && typeof written.value === 'number'
    ? written.value
    : UNKNOWN
}

function afterName(operation, name, value, outerHost) {
  if (operation.kind === 'host-write' && operation.name === name) return UNKNOWN
  const parts = partsOf(operation)
  if (outerHost && !parts.length && mayThrow(operation)) return UNKNOWN
  let current = value
  for (const part of parts) {
    const constant = constantWrite(part, name)
    if (constant !== null) current = constant
    else if (
      outerHost
        ? !quietHostWrite(part, outerHost)
        : occurrences(part, name).some(isWrite)
    )
      current = UNKNOWN
  }
  return current
}

/**
 * The control edges of one function's cases, `fn` its function record: solved by the backend's
 * control solver when first read, and again after a retarget changed them. `valuesBefore` and
 * `edgesInto` read them.
 */
export class CaseEdges {
  constructor(fn, cases) {
    this.fn = fn
    this.cases = cases
    this.solved = null
    // The cases that go on to their `nextPc`, by the first solve: a retarget changes no case's
    // kind, and the jumps it adds never fall through.
    this.continues = null
  }

  solve() {
    if (this.solved) return this.solved
    const control = solveControl(this.fn, this.cases)
    const { edges } = control
    const byPc = new Map(this.cases.map((item) => [item.pc, item]))
    const routed = edges.filter(({ targetPc }) => targetPc !== null)
    if (!this.continues)
      this.continues = new Set(
        routed
          .filter(
            ({ kind, sourcePc, targetPc }) =>
              CONTINUING_EDGES.has(kind) ||
              (kind === 'conditional' &&
                targetPc === byPc.get(sourcePc).nextPc),
          )
          .map(({ sourcePc }) => sourcePc),
      )
    this.solved = {
      byPc,
      from: Map.groupBy(routed, ({ sourcePc }) => sourcePc),
      control,
    }
    return this.solved
  }

  // Each definition's uses, by the solver's reaching definitions: definition pc (a string) to its
  // reading cases `[{ pc, register }]`.
  uses() {
    const { control } = this.solve()
    return reachingDefinitionUses(this.cases, control.reachingDefinitions)
  }

  // The literal reads of the cases as solved (`LiteralReads`).
  literalReads() {
    const { control } = this.solve()
    return new LiteralReads(this.cases, control)
  }

  // The variable's value before each case, by a forward pass to a fixpoint (`outerHost` as for
  // `after`); the function is entered with the value unknown. A throw leaves its case part-way,
  // so a handler route carries the value the case was entered with where the case writes the
  // variable nowhere, and none otherwise; a route writing the register loses it. A pc absent from
  // the map is unreached.
  valuesBefore(variable, outerHost = null) {
    const { byPc, from } = this.solve()
    const startPc = this.fn.startPc
    const before = new Map([[startPc, UNKNOWN]])
    const work = [startPc]
    while (work.length) {
      const pc = work.pop()
      const item = byPc.get(pc)
      if (!item) continue
      const entering = before.get(pc)
      const out = after(item.operation, variable, entering, outerHost)
      const writes =
        after(item.operation, variable, UNTOUCHED, outerHost) !== UNTOUCHED
      for (const edge of from.get(pc) ?? []) {
        let carried = out
        if (edge.route === 'exceptional') carried = writes ? UNKNOWN : entering
        if (edge.writes.some(({ register }) => register === variable.register))
          carried = UNKNOWN
        const known = before.get(edge.targetPc)
        const seen = before.has(edge.targetPc)
        if (seen && (known === carried || known === UNKNOWN)) continue
        before.set(edge.targetPc, seen ? UNKNOWN : carried)
        work.push(edge.targetPc)
      }
    }
    return before
  }

  // The resets `first` is entered from alone, in order: a straight run of cases `reset` accepts,
  // each entered only from the one before. Entry and back edges meet at them, ahead of `first`.
  resetsBefore(first, reset) {
    const resets = []
    const seen = new Set([first.pc])
    for (let at = first; ; ) {
      const into = this.edgesInto(at.pc)
      const from = into.length === 1 ? into[0].from : null
      if (!from || seen.has(from.pc) || !reset(from)) break
      resets.unshift(from)
      seen.add(from.pc)
      at = from
    }
    return resets
  }

  // The edges into `pc`, as `{ from, retarget }`, looking through jump steps: a jump runs nothing,
  // so an edge into one is an edge into its target, and retargeting it skips the step. Function
  // entry is an edge with no source. A fall-through edge (a call's continuation is one) is
  // retargeted through a new `jump` case at a fresh pc, added to the cases and returned for the
  // caller's own index: a case falls through only to a pc above its own, and a jump stays a
  // transfer (a `continue`, a `break`) where a fall-through would not be one. A jump or branch
  // retargeted returns null. A handler route is no edge here: it cannot be retargeted, so a test
  // it enters stays.
  edgesInto(pc, seen = new Set()) {
    if (!this.continues) this.solve()
    if (seen.has(pc)) return []
    seen.add(pc)
    const edges = this.fn.startPc === pc ? [{ from: null, retarget: null }] : []
    for (const item of this.cases) {
      const { operation } = item
      const jumpsHere =
        (operation.kind === 'jump' || operation.kind === 'branch') &&
        operation.target === pc
      const fallsHere =
        operation.kind !== 'jump' &&
        this.continues.has(item.pc) &&
        item.nextPc === pc
      if (operation.kind === 'jump' && jumpsHere) {
        edges.push(...this.edgesInto(item.pc, seen))
        continue
      }
      if (jumpsHere)
        edges.push({
          from: item,
          retarget: (to) => {
            operation.target = to
            this.solved = null
            return null
          },
        })
      if (fallsHere)
        edges.push({
          from: item,
          retarget: (to) => {
            const jump = {
              pc: freshPc(this.cases),
              nextPc: null,
              operation: { kind: 'jump', target: to },
            }
            jump.nextPc = jump.pc + 1
            this.cases.push(jump)
            item.nextPc = jump.pc
            this.solved = null
            return jump
          },
        })
    }
    return edges
  }
}

// A pc above every case's: where a case a fold adds goes.
export const freshPc = (cases) => Math.max(...cases.map(({ pc }) => pc)) + 1
