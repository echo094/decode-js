import * as t from '@babel/types'
import { declaresName, hostOccurrences } from '../host-names/host-names.js'
import { isWrite } from '../host-names/writes.js'
import { localCaptureRegisterSet } from '../../switch/model/operations.js'
import {
  CaseEdges,
  UNKNOWN,
  after,
  constantWrite,
  freshPc,
  isReset,
  partsOf,
} from './region-edges.js'
import { nodesUnder } from '../syntax/walks.js'

// A state that only tests a variable, against a number (`S = K === V ? a : b`) or alone
// (`S = V ? a : b`), is decided on every edge whose value of V is known. An island program writes a
// flag of its host's outer function as its last write, and the one state its case jumps to compares
// that flag; a `for` loop's first-pass flag dispatched as a state, `S = F ? <update> : <test>`, is
// tested alone. Each such edge goes straight to the arm the test takes; an edge whose value is
// unknown still runs the test. A state may write constants to other names ahead of its test, as the
// sample's loop heads reset their body's variables before the dispatched flag: the edges into those
// resets are then the test's, each decided one going to a copy of the resets per arm taken, then to
// the arm. V's writes stay: once no test reads them, they are unread writes, which
// `removeUnreadWrites` drops (a register's, the backend drops as dead definitions).
//
// V is a host name, tested by an `expression`; or, in a frame of the slot program, a register,
// tested by a run of register cases into the branch, the same tests lowered (`registerTest`): the
// frame's own register (one a closure captures is kept), or an enclosing frame's, read by
// `upvalue-read`, under the outer variable's rule.

// The test a state's value makes of one variable, `{ name, holds }`, `holds(value)` telling whether
// it is true for a number the variable holds: `K === V`, `V === K`, `K !== V` or `V !== K`, the
// same with `==` and `!=`, K a number, or the name alone, true when the number is (neither 0 nor
// NaN). A test is decided only on an edge carrying a number, and there each runs nothing: a
// comparison of two numbers coerces nothing, so `==` is `===`, and a number's truthiness reads
// nothing.
function variableTest(node) {
  if (t.isIdentifier(node)) return { name: node.name, holds: Boolean }
  if (
    !t.isBinaryExpression(node) ||
    !['===', '!==', '==', '!='].includes(node.operator)
  )
    return null
  const [constant, variable] = t.isNumericLiteral(node.left)
    ? [node.left, node.right]
    : [node.right, node.left]
  if (!t.isNumericLiteral(constant) || !t.isIdentifier(variable)) return null
  const equal = ['===', '=='].includes(node.operator)
  return {
    name: variable.name,
    holds: (value) => (value === constant.value) === equal,
  }
}

// The syntax a case runs: a block's statements, and every node its operation holds (an
// `expression` value, a written value), each read as a statement.
function caseCode({ operation }) {
  const nodes = []
  const visit = (value) => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) return value.forEach(visit)
    if (typeof value.type === 'string' && t.isNode(value))
      return nodes.push(value)
    Object.values(value).forEach(visit)
  }
  visit(operation)
  return nodes.map((node) =>
    t.isStatement(node)
      ? node
      : { type: 'ExpressionStatement', expression: node },
  )
}

// Whether every identifier spelled `name` in the cases' code names one binding, the function's:
// no scope inside a case declares the name again. Each case is read in a block of its own, so a
// lexical declaration at a case's top hides the name too. A nested frame's code is no case (its
// function is a `closure` operation), so a name it declares again is its own.
function onlyCaseBinding(cases, name) {
  const root = t.blockStatement(
    cases.map((item) => t.blockStatement(caseCode(item))),
  )
  const own = new Set(
    hostOccurrences(root, new Set([name])).map(({ node }) => node),
  )
  return !nodesUnder(root).some(
    (node) => t.isIdentifier(node, { name }) && !own.has(node),
  )
}

// The cases a register test's run may hold, which run nothing and throw nothing: a number, a copy,
// a strict comparison, a captured register's read.
function runOperation({ kind, value }) {
  if (kind === 'upvalue-read') return true
  if (kind !== 'assign') return false
  return (
    value.kind === 'register' ||
    (value.kind === 'literal' && typeof value.value === 'number') ||
    (value.kind === 'binary' && ['===', '!=='].includes(value.operator))
  )
}

// What each register holds after a run: `{ number }`, `{ variable }` (a register read from before
// the run, or a capture), `{ compare, constant, equal }` (the variable strictly compared with a
// number), or `{}`. Returns the reader of a register's term.
function runTerms(run) {
  const terms = new Map()
  const term = (register) => terms.get(register) ?? { variable: { register } }
  for (const { operation } of run) {
    const { destination, value } = operation
    if (operation.kind === 'upvalue-read')
      terms.set(destination, { variable: { capture: operation.index } })
    else if (value.kind === 'literal')
      terms.set(destination, { number: value.value })
    else if (value.kind === 'register')
      terms.set(destination, term(value.index))
    else {
      const left = term(value.left)
      const right = term(value.right)
      const [constant, variable] =
        left.number === undefined ? [right, left] : [left, right]
      terms.set(
        destination,
        constant.number !== undefined && variable.variable
          ? {
              compare: variable.variable,
              constant: constant.number,
              equal: value.operator === '===',
            }
          : {},
      )
    }
  }
  return term
}

// The test a branch condition's term makes: `{ variable, holds }`, or null.
function termTest(term) {
  if (term.variable) return { variable: term.variable, holds: Boolean }
  if (!term.compare) return null
  const { constant, equal } = term
  return {
    variable: term.compare,
    holds: (value) => (value === constant) === equal,
  }
}

function variableKey({ name, register, capture }) {
  if (name !== undefined) return `name:${name}`
  if (register !== undefined) return `register:${register}`
  return `capture:${capture}`
}

class DecidedTests {
  constructor(model, host, functionId) {
    this.fn = model.functions.functions.find(({ id }) => id === functionId)
    this.cases = model.instructionsByFunction.get(this.fn.id)
    this.byPc = new Map(this.cases.map((item) => [item.pc, item]))
    this.edges = new CaseEdges(this.fn, this.cases)
    this.host = host
    this.captured = localCaptureRegisterSet(this.cases)
    this.decided = 0
    this.kept = 0
  }

  run() {
    const uses = this.edges.uses()
    const written = this.numbersWritten()
    const tests = this.cases
      .map((item) => this.test(item, uses))
      .filter((test) => test && written.has(variableKey(test.variable)))
    const byVariable = Map.groupBy(tests, (test) => variableKey(test.variable))
    for (const [key, list] of byVariable)
      this.decideVariable(
        { ...list[0].variable, written: written.get(key) },
        list,
      )
    return { decided: this.decided, kept: this.kept }
  }

  // Each variable some case writes a number to, by key: a name (a part `V = <number>`), a register
  // (an assign of a number) or a capture (an `upvalue-write` of a register holding a number there;
  // its value, the map of those writes to their numbers). A test of any other variable cannot be
  // decided on any edge: it is not read.
  numbersWritten() {
    const written = new Map()
    const literals = this.edges.literalReads()
    for (const { pc, operation } of this.cases) {
      for (const part of partsOf(operation))
        if (
          t.isAssignmentExpression(part, { operator: '=' }) &&
          t.isIdentifier(part.left) &&
          constantWrite(part, part.left.name) !== null
        )
          written.set(`name:${part.left.name}`, null)
      if (
        operation.kind === 'assign' &&
        operation.value.kind === 'literal' &&
        typeof operation.value.value === 'number'
      )
        written.set(`register:${operation.destination}`, null)
      const number =
        operation.kind === 'upvalue-write'
          ? literals.at(pc, operation.source)?.value
          : undefined
      if (typeof number === 'number') {
        const key = `capture:${operation.index}`
        if (!written.get(key)) written.set(key, new Map())
        written.get(key).set(operation, number)
      }
    }
    return written
  }

  // The test whose run ends at `item`, a branch: `{ entry, branch, resets, variable, holds }`, the
  // edges into `entry` (the resets' first case, or the run's) being the test's. A host test is an
  // assign of an `expression` testing a name, then, entered only from it, the branch on that
  // register, its only use. A register test is the longest straight run into the branch of cases
  // that run nothing (`runOperation`), each entered only from the one before and each definition
  // read only inside the run; the branch's condition holds the variable, a copy of it, or the
  // variable strictly compared with a number.
  test(branch, uses) {
    if (branch.operation.kind !== 'branch') return null
    const into = this.edges.edgesInto(branch.pc)
    const from = into.length === 1 ? into[0].from : null
    const tested = from && this.hostTest(from, branch, uses)
    const found = tested ?? this.registerTest(branch, uses)
    if (!found) return null
    const { name, register } = found.variable
    const resets = this.edges.resetsBefore(found.first, (item) =>
      isReset(item, { names: name ? [name] : [], register }),
    )
    return {
      entry: resets[0] ?? found.first,
      branch,
      resets,
      variable: found.variable,
      holds: found.holds,
    }
  }

  hostTest(item, branch, uses) {
    const { operation } = item
    if (operation.kind !== 'assign' || operation.value.kind !== 'expression')
      return null
    const tested = variableTest(operation.value.node)
    const reads = uses.get(String(item.pc)) ?? []
    if (
      !tested ||
      branch.operation.condition !== operation.destination ||
      reads.length !== 1 ||
      reads[0].pc !== branch.pc
    )
      return null
    return { first: item, variable: { name: tested.name }, holds: tested.holds }
  }

  registerTest(branch, uses) {
    const run = [branch]
    const inRun = new Set([branch.pc])
    for (;;) {
      const into = this.edges.edgesInto(run[0].pc)
      const from = into.length === 1 ? into[0].from : null
      const reads = from ? (uses.get(String(from.pc)) ?? []) : []
      if (
        !from ||
        inRun.has(from.pc) ||
        !runOperation(from.operation) ||
        !reads.length ||
        !reads.every(({ pc }) => inRun.has(pc))
      )
        break
      run.unshift(from)
      inRun.add(from.pc)
    }
    const term = runTerms(run.slice(0, -1))
    const tested = termTest(term(branch.operation.condition))
    return tested && { first: run[0], ...tested }
  }

  // The pc a decided edge goes to: the arm itself, or, past resets, their copy for that arm, the
  // resets' cases then a jump to the arm, made once per arm. `copies` maps an arm to its copy;
  // `value` is the variable's value on the edge, kept as the copy's own value before it when
  // every edge agrees.
  armEntry(test, arm, value, copies, before) {
    if (!test.resets.length) return arm
    const copy = copies.get(arm)
    if (copy) {
      if (before.get(copy) !== value) before.set(copy, UNKNOWN)
      return copy
    }
    const pc = freshPc(this.cases)
    const added = test.resets.map(({ operation }, index) => ({
      pc: pc + index,
      nextPc: pc + index + 1,
      operation: copyOperation(operation),
    }))
    added.push({
      pc: pc + added.length,
      nextPc: pc + added.length + 1,
      operation: { kind: 'jump', target: arm },
    })
    for (const item of added) {
      this.cases.push(item)
      this.byPc.set(item.pc, item)
    }
    copies.set(arm, pc)
    before.set(pc, value)
    return pc
  }

  // Whether the variable's tests may be read: a host variable a nested function writes may change
  // between any two cases, and a name a scope inside a case declares again is not one binding;
  // a register a closure captures, likewise. Returns the outer host for an outer name, else null,
  // or false when every test is kept.
  scope(variable) {
    if (variable.register !== undefined)
      return this.captured.has(variable.register) ? false : null
    if (variable.capture !== undefined) return null
    const { name } = variable
    const found = hostOccurrences(this.host, new Set([name]))
    const own = declaresName(this.host, name)
    if (
      (own &&
        found.some(
          (occurrence) => occurrence.inFunction && isWrite(occurrence),
        )) ||
      !onlyCaseBinding(this.cases, name)
    )
      return false
    return own ? null : this.host
  }

  decideVariable(variable, tests) {
    const outerHost = this.scope(variable)
    if (outerHost === false) {
      this.kept += tests.length
      return
    }
    const before = this.edges.valuesBefore(variable, outerHost)
    for (const test of tests) {
      // Each edge with the value it carries. A test is decided only where every edge into it
      // carries one: an edge decided beside one kept would enter the arms beside the test, which
      // no structured statement writes, so the test is decided whole or left as it is.
      const edges = this.edges.edgesInto(test.entry.pc).map((edge) => {
        let value = edge.from
          ? after(
              edge.from.operation,
              variable,
              before.get(edge.from.pc),
              outerHost,
            )
          : UNKNOWN
        for (const reset of test.resets)
          value = after(reset.operation, variable, value, outerHost)
        return { edge, value }
      })
      if (
        edges.some(
          ({ edge, value }) =>
            value === UNKNOWN || value === undefined || !edge.retarget,
        )
      ) {
        this.kept++
        continue
      }
      const copies = new Map()
      for (const { edge, value } of edges) {
        const holds = test.holds(value)
        const { when, target } = test.branch.operation
        const taken = when === 'true' ? holds : !holds
        const arm = taken ? target : test.branch.nextPc
        const added = edge.retarget(
          this.armEntry(test, arm, value, copies, before),
        )
        if (added) this.byPc.set(added.pc, added)
      }
      this.decided++
    }
  }
}

// A reset's operation copied for a decided arm: a block's statements cloned, a register assign as
// it is.
function copyOperation(operation) {
  if (operation.kind !== 'js-block')
    return { ...operation, value: { ...operation.value } }
  return {
    kind: 'js-block',
    statements: operation.statements.map((statement) =>
      t.cloneNode(statement, true),
    ),
  }
}

/**
 * Decides, in place, each test of a region model that compares a variable with a number, or tests
 * it alone, where the edge into it carries the variable's value as a constant: the edge goes
 * straight to the arm the test takes. Returns `{ decided, kept }`, counts of tests decided on every
 * edge into them and of tests some edge still runs. `host` is the function whose code the model
 * holds (the loop's, or the frame's own); `functionId` the model's function read, the first by
 * default.
 */
export function foldDecidedTests(
  model,
  host,
  functionId = model.functions.functions[0].id,
) {
  const result = new DecidedTests(model, host, functionId).run()
  model.instructionCount = [...model.instructionsByFunction.values()].reduce(
    (sum, cases) => sum + cases.length,
    0,
  )
  return result
}
