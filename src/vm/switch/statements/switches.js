import {
  armWalk,
  closeConditional,
  loopBounds,
  loopStops,
  trailingRuns,
} from './conditionals.js'
import { SwitchBodies } from './switch-bodies.js'
import { isJumpStep } from '../model/model.js'

// Switch regions: a chain of strict-equality tests on one discriminant, read back as a `switch`.

// The registers an operation writes.
function writtenRegisters(operation) {
  if (operation.kind === 'catch-setup') return [operation.exceptionRegister]
  if (operation.kind === 'finally-setup')
    return [operation.continuation, operation.payload]
  return Number.isSafeInteger(operation.destination)
    ? [operation.destination]
    : []
}

const RUN_BREAKING_KINDS = new Set([
  'branch',
  'indirect-jump',
  'for-in-next',
  'return',
  'throw',
  'leave',
  'catch-setup',
  'finally-setup',
  'handler-pop',
])

// A switch is a chain of two-way tests that compare one register, the discriminant, with `===`
// against each case's value, in order, while nothing in the chain writes it: a test's match route
// enters its case body, its miss route runs the next case's value into the next test, and the
// last miss enters the default body or the end. That is how a native switch selects a clause, so
// the chain is one when its case bodies share routes a conditional cannot express (a body falling
// into the next one, a default in the middle): a test in it whose arms meet without a first
// block. The switch ends at the block every body's normal exit reaches; its clauses are ordered so
// that each body falling into another is followed by it, a default placed where that holds.
export function findSwitchRegions(view, loops) {
  return new SwitchFinder(view, loops).find()
}

// The operands of the `===` whose result the branch reads, when nothing after it writes the result
// or either operand.
function compared(operations, condition) {
  const index = operations.findLastIndex((operation) =>
    writtenRegisters(operation).includes(condition),
  )
  const operation = operations[index]
  if (
    operation?.kind !== 'assign' ||
    operation.value.kind !== 'binary' ||
    operation.value.operator !== '==='
  )
    return null
  const operands = [operation.value.left, operation.value.right]
  const rewritten = operations
    .slice(index + 1)
    .some((later) =>
      writtenRegisters(later).some(
        (register) => register === condition || operands.includes(register),
      ),
    )
  return rewritten ? null : operands
}

// Whether clauses in this order keep each body that falls into another right before it, with each
// entry's clauses together.
function clausesFit(clauses, fallsInto) {
  const groups = []
  for (const clause of clauses)
    if (groups.at(-1)?.entryBlockId === clause.entryBlockId)
      groups.at(-1).clauses.push(clause)
    else groups.push({ entryBlockId: clause.entryBlockId, clauses: [clause] })
  if (
    new Set(groups.map(({ entryBlockId }) => entryBlockId)).size !==
    groups.length
  )
    return false
  return groups.every(
    ({ entryBlockId }, index) =>
      !fallsInto.has(entryBlockId) ||
      groups[index + 1]?.entryBlockId === fallsInto.get(entryBlockId),
  )
}

// The clauses in case order, a default placed at the last position that fits; null when none fits.
function orderClauses(cases, defaultEntry, fallsInto) {
  const caseClauses = cases.map(({ entryBlockId }, caseIndex) => ({
    caseIndex,
    entryBlockId,
  }))
  if (defaultEntry === null)
    return clausesFit(caseClauses, fallsInto) ? caseClauses : null
  for (let position = caseClauses.length; position >= 0; position -= 1) {
    const candidate = [
      ...caseClauses.slice(0, position),
      { caseIndex: null, entryBlockId: defaultEntry },
      ...caseClauses.slice(position),
    ]
    if (clausesFit(candidate, fallsInto)) return candidate
  }
  return null
}

// One function's switch chains: its two-way tests, the chains they head, and each chain's region.
// The walks are the function view's: the conditional finder's arms, a jump step followed up to a
// loop head, and the view's dominators.
class SwitchFinder {
  constructor(view, loops) {
    const { blocks, edges, graph } = view
    this.view = view
    this.blocks = blocks
    this.edges = edges
    this.graph = graph
    this.loops = loops
    this.normal = view.normalEdges
    const walk = armWalk(blocks, graph, view.loopHeads)
    this.arms = walk.adjacency
    this.throughJumps = walk.throughJumps
    this.blockById = view.blockById
    this.startPc = new Map(blocks.map((block) => [block.id, block.startPc]))
    this.reachable = view.reachable
    this.predecessors = new Map(blocks.map((block) => [block.id, []]))
    for (const [source, successors] of this.normal)
      if (this.reachable.has(source))
        for (const { target } of successors)
          this.predecessors.get(target).push(source)
    this.captured = new Set(
      blocks.flatMap(({ instruction: { operation } }) =>
        operation.kind === 'closure'
          ? operation.captures
              .filter(({ kind }) => kind === 'local')
              .map(({ index }) => index)
          : [],
      ),
    )
  }

  stopsOf(id) {
    return new Set(loopStops(this.loops, id))
  }

  next(id) {
    const successors = this.normal.get(id)
    return successors?.length === 1 ? successors[0].target : null
  }

  // A try setup's routes include its handler's, so a try inside a body is a member with its catch
  // or finalizer.
  routes(id) {
    const kind = this.blockById.get(id).instruction.operation.kind
    return kind === 'catch-setup' || kind === 'finally-setup'
      ? this.graph.adjacency.get(id)
      : (this.normal.get(id) ?? [])
  }

  operationOf(id) {
    return this.blockById.get(id).instruction.operation
  }

  // The jump steps before `id`'s entry, up to a loop head, where a loop's next pass starts.
  stepsTo(id) {
    const steps = []
    while (
      isJumpStep(this.blockById.get(id)) &&
      !this.view.loopHeads.has(id) &&
      !steps.includes(id) &&
      this.next(id) !== null
    ) {
      steps.push(id)
      id = this.next(id)
    }
    return { entry: id, steps }
  }

  twoWay(id) {
    const leaf = this.blockById.get(id).instruction
    if (!this.reachable.has(id) || leaf.operation.kind !== 'branch') return null
    const outgoing = this.edges.filter((edge) => edge.sourcePc === leaf.pc)
    const conditional = outgoing.find(({ kind }) => kind === 'conditional')
    const fallthrough = outgoing.find(({ kind }) => kind === 'fallthrough')
    if (
      !conditional ||
      !fallthrough ||
      conditional.targetPc === null ||
      fallthrough.targetPc === null
    )
      return null
    const [match, miss] =
      leaf.operation.when === 'false'
        ? [fallthrough, conditional]
        : [conditional, fallthrough]
    const blockAt = (pc) => this.graph.byPc.get(pc).id
    return {
      testBlockId: id,
      condition: leaf.operation.condition,
      match: blockAt(match.targetPc),
      miss: blockAt(miss.targetPc),
      branchId: blockAt(conditional.targetPc),
      fallthroughId: blockAt(fallthrough.targetPc),
    }
  }

  // The head's comparison may come from the straight run that enters its test.
  headOperands(test) {
    let operations = []
    let current = test.testBlockId
    for (;;) {
      const operands = compared(operations, test.condition)
      if (operands) return operands
      const preds = this.predecessors.get(current)
      if (preds.length !== 1 || this.next(preds[0]) !== current) return null
      current = preds[0]
      operations = [this.operationOf(current), ...operations]
    }
  }

  // The next case: the straight run from a miss route to the next test, entered only from it.
  nextCase(test) {
    const runBlockIds = []
    let current = test.miss
    let from = test.testBlockId
    while (!runBlockIds.includes(current)) {
      const preds = this.predecessors.get(current)
      if (preds.length !== 1 || preds[0] !== from) return null
      const following = this.twoWay(current)
      if (following) {
        const operations = runBlockIds.map((id) => this.operationOf(id))
        if (operations.some(({ kind }) => RUN_BREAKING_KINDS.has(kind)))
          return null
        const operands = compared(operations, following.condition)
        return operands
          ? { ...following, runBlockIds, operands, operations }
          : null
      }
      if (this.next(current) === null) return null
      runBlockIds.push(current)
      from = current
      current = this.next(current)
    }
    return null
  }

  // The discriminant is the compared register the chain never writes; a case value register is
  // written by the runs, often one register reused for every value. A captured discriminant holds
  // only while the runs are plain assignments.
  discriminantOf(chain, candidates) {
    const written = new Set(
      chain.flatMap(({ operations }) =>
        operations.flatMap((operation) => writtenRegisters(operation)),
      ),
    )
    const unwritten = [...candidates].filter(
      (register) => !written.has(register),
    )
    const discriminant = unwritten.length === 1 ? unwritten[0] : null
    if (discriminant === null) return null
    return !this.captured.has(discriminant) ||
      chain.every(({ operations }) =>
        operations.every(({ kind }) => kind === 'assign'),
      )
      ? discriminant
      : null
  }

  // The longest chain from `head` whose tests share one compared register and never write it.
  chainFrom(head) {
    const operands = this.headOperands(head)
    if (!operands) return null
    const chain = [{ ...head, runBlockIds: [], operands, operations: [] }]
    let candidates = new Set(operands)
    for (;;) {
      const following = this.nextCase(chain.at(-1))
      if (!following) break
      const shared = following.operands.filter((register) =>
        candidates.has(register),
      )
      if (!shared.length) break
      candidates = new Set(shared)
      chain.push(following)
    }
    while (chain.length >= 2) {
      const discriminant = this.discriminantOf(chain, candidates)
      if (discriminant !== null) return { chain, discriminant }
      chain.pop()
      candidates = new Set(
        chain
          .map(({ operands }) => operands)
          .reduce((left, right) =>
            left.filter((value) => right.includes(value)),
          ),
      )
    }
    return null
  }

  // Where a test's arms first meet short of `stops`; null when they meet without a first block.
  mergeOf(test, stops) {
    return closeConditional(
      test,
      { adjacency: this.arms, throughJumps: this.throughJumps },
      {
        stops,
        dom: this.view.dom,
      },
    ).merge
  }

  // A chain is a switch only when a test's arms meet without a first block. A loop's trailing run
  // is a stop, though it may be the code after the switch: arms that first meet at a case's body
  // only because another route into that run is not followed meet without a first block too.
  unmerged(chain) {
    const bodies = new Set(chain.map(({ match }) => this.stepsTo(match).entry))
    return chain.some((test) => {
      const { testBlockId } = test
      const merge = this.mergeOf(test, this.stopsOf(testBlockId))
      return (
        !merge ||
        (bodies.has(merge) &&
          !this.mergeOf(test, new Set(loopBounds(this.loops, testBlockId))))
      )
    })
  }

  // The switch region a chain heads, and the labeled block its later ends need; null when the
  // chain is no switch.
  regionOf(head, { chain, discriminant }) {
    if (!this.unmerged(chain)) return null
    const cases = chain.map((test) => {
      const { entry: entryBlockId, steps } = this.stepsTo(test.match)
      return {
        testBlockId: test.testBlockId,
        value: test.operands.find((register) => register !== discriminant),
        runBlockIds: test.runBlockIds,
        stepBlockIds: steps,
        entryBlockId,
      }
    })
    if (cases.some(({ value }) => value === undefined)) return null
    const miss = this.stepsTo(chain.at(-1).miss)
    const bodies = new SwitchBodies(this, cases, miss, {
      stops: this.stopsOf(head.testBlockId),
      runs: trailingRuns(this.loops, head.testBlockId),
    })
    const bounds = bodies.bounds()
    if (!bounds) return null
    const { end, members, blockEnds } = bounds
    const fallsInto = bodies.fallsInto(end)
    if (!fallsInto) return null
    const hasDefault = miss.entry !== end
    const clauses = orderClauses(
      cases,
      hasDefault ? miss.entry : null,
      fallsInto,
    )
    if (!clauses) return null
    return {
      region: {
        kind: 'switch',
        testBlockId: head.testBlockId,
        discriminant,
        cases,
        defaultEntryBlockId: hasDefault ? miss.entry : null,
        defaultStepBlockIds: miss.steps,
        clauses,
        continuationBlockId: end,
        memberBlockIds: [...members].sort(
          (left, right) => this.startPc.get(left) - this.startPc.get(right),
        ),
        proof:
          'a chain of === tests on one unchanged register whose case bodies share routes; each body falling into another is followed by it',
      },
      labeled: blockEnds.length
        ? {
            kind: 'labeled-block',
            headBlockId: head.testBlockId,
            endBlockIds: blockEnds,
            innerStopBlockIds: [],
            proof:
              'a labeled exit leaves the switch past its end, code every clause body runs',
          }
        : null,
    }
  }

  find() {
    const chains = this.blocks
      .map(({ id }) => this.twoWay(id))
      .filter(Boolean)
      .map((test) => ({ head: test, found: this.chainFrom(test) }))
      .filter(({ found }) => found)
    const continued = new Set(
      chains.flatMap(({ found }) =>
        found.chain.slice(1).map(({ testBlockId }) => testBlockId),
      ),
    )
    const regions = []
    const labeled = []
    for (const { head, found } of chains) {
      if (continued.has(head.testBlockId)) continue
      const result = this.regionOf(head, found)
      if (!result) continue
      regions.push(result.region)
      if (result.labeled) labeled.push(result.labeled)
    }
    return { regions, labeled }
  }
}
