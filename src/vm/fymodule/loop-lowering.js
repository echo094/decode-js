import * as t from '@babel/types'
import { declines } from '../decline.js'
import { emitVmSwitchRegion } from '../switch/to-source.js'
import {
  decline,
  isDispatcherLoop,
  readDispatcher,
  stateOccurrences,
} from './dispatcher/dispatcher.js'
import { declaresName, hostOccurrences } from './host-names/host-names.js'
import { foldDecidedTests } from './flag-folds/decided-tests.js'
import { foldLoopFlags } from './flag-folds/loop-flags.js'
import { lowerRegion } from './lower.js'
import { markSwitched, oneSwitchLevel } from './dispatcher/slot-switch.js'
import { writeBranchStatements } from './dispatcher/statement-forms.js'
import { nodesUnder } from './syntax/walks.js'

// The fymodule frontend's loop walk: each flattened loop of the program read as a region model and
// written back by the shared backend as statements of its host, innermost first, so an outer
// loop's states carry each inner region as host statements. A loop whose state other code may
// write becomes one switch level, which the slot program lowers once the islands are decoded.

const { accepted, refused } = declines('fymodule-frontend')

// Every label name of the program, so each region's label is new.
function labelNames(ast) {
  const names = new Set()
  t.traverseFast(ast, (node) => {
    if (t.isLabeledStatement(node)) names.add(node.label.name)
  })
  return names
}

/**
 * The walk that lowers the flattened loops of a program in place, innermost first. `region` reads
 * one loop as its lowering will, without changing the tree.
 */
export class LoopLowering {
  constructor(ast) {
    this.labels = labelNames(ast)
    this.lowered = []
    this.switched = []
    this.refusals = []
    // The nodes from the program down to the one being rewritten, each with the key and index
    // of the next.
    this.ancestors = []
  }

  // The labels around the loop that end where the loop ends: each step up is a label, the last
  // statement of a block, or a try's block or catch clause, whose end runs on to the end of the
  // step above it.
  exitLabels() {
    const labels = new Set()
    for (const { node, key, index } of [...this.ancestors].reverse()) {
      if (t.isLabeledStatement(node)) labels.add(node.label.name)
      else if (t.isBlockStatement(node)) {
        if (index !== node.body.length - 1) break
      } else if (
        !t.isCatchClause(node) &&
        !(t.isTryStatement(node) && (key === 'block' || key === 'handler'))
      )
        break
    }
    return labels
  }

  freshLabel() {
    let index = this.labels.size
    while (this.labels.has(`region${index}`)) index++
    const label = `region${index}`
    this.labels.add(label)
    return label
  }

  // The occurrences in the host of `names` that lie outside the loop.
  outside(host, loop, occurrences) {
    const inside = new Set(nodesUnder(loop))
    return occurrences.filter(({ node }) => !inside.has(node))
  }

  // A slot state `a[N]` is the loop's own only while nothing reaches `a` but constant indexes: a
  // dynamic index or the array passed on (the bytecode islands write `v[]` and `l[]` so) may write
  // the state where no case shows it.
  slotReached(state, functions) {
    if (!t.isMemberExpression(state)) return false
    const name = state.object.name
    const owner =
      [...functions].reverse().find((fn) => declaresName(fn, name)) ??
      functions[0]
    const constantIndex = ({ parent, key }) =>
      key === 'object' &&
      t.isMemberExpression(parent) &&
      parent.computed &&
      t.isNumericLiteral(parent.property)
    // Its declaration with an array literal makes the array the slots live in.
    const declaration = ({ parent, key }) =>
      t.isVariableDeclarator(parent) &&
      key === 'id' &&
      t.isArrayExpression(parent.init)
    return hostOccurrences(owner, new Set([name])).some(
      (found) => !constantIndex(found) && !declaration(found),
    )
  }

  // The header's bare declarations the host uses; a header variable used outside the loop refuses.
  usedBare(host, loop, dispatcher) {
    const headerNames = new Set(dispatcher.header.map((d) => d.id.name))
    if (this.outside(host, loop, hostOccurrences(host, headerNames)).length)
      decline(
        'header-escapes',
        'The host uses a header variable outside its loop',
      )
    const declared = new Set(dispatcher.bare.map((d) => d.id))
    return new Set(
      hostOccurrences(host, new Set(dispatcher.bare.map((d) => d.id.name)))
        .filter(({ node }) => !declared.has(node))
        .map(({ node }) => node.name),
    )
  }

  // A loop whose state other code may write keeps its loop and every state write; its dispatch
  // becomes one switch level. The names its header and cases no longer declare are declared
  // before it.
  switchLevel(loop, dispatcher, host) {
    const used = this.usedBare(host, loop, dispatcher)
    const { body, lost, arms, mask } = oneSwitchLevel(dispatcher)
    const names = [
      ...dispatcher.bare.map((d) => d.id.name).filter((name) => used.has(name)),
      ...lost,
    ]
    if (names.length && this.ancestors.at(-1).index === null)
      decline('slot-declaration-place', 'No statement list holds the loop')
    loop.body = body
    markSwitched(loop, dispatcher, mask)
    return {
      statements: [
        ...(names.length
          ? [
              t.variableDeclaration(
                'var',
                names.map((name) => t.variableDeclarator(t.identifier(name))),
              ),
            ]
          : []),
        loop,
      ],
      switched: { arms, mask },
    }
  }

  // The loop read as a region: `{ dispatcher, model, used }`, or `{ dispatcher, reached: true }`
  // when other code may write its state; a refusal throws. `ancestors`, when given, are the nodes
  // from the program down to the loop, as `rewrite` keeps them.
  region(loop, functions, ancestors = this.ancestors) {
    const saved = this.ancestors
    this.ancestors = ancestors
    try {
      const host = functions.at(-1)
      const dispatcher = readDispatcher(loop)
      if (this.slotReached(dispatcher.state, functions))
        return { dispatcher, reached: true }
      // A declarator without initializer neither reads nor writes the state.
      const bare = ({ parent, key }) =>
        t.isVariableDeclarator(parent) && key === 'id' && !parent.init
      if (
        this.outside(host, loop, stateOccurrences(host, dispatcher.state)).some(
          (found) => !bare(found),
        )
      )
        decline('state-escapes', 'The host uses the state outside its loop')
      const used = this.usedBare(host, loop, dispatcher)
      const model = lowerRegion(dispatcher, this.exitLabels())
      return { dispatcher, model, used }
    } finally {
      this.ancestors = saved
    }
  }

  // The loop's replacement: the init's other writes, the header's bare declarations the host still
  // uses, then the region.
  replacement(loop, functions) {
    const host = functions.at(-1)
    const { dispatcher, reached, model, used } = this.region(loop, functions)
    if (reached) return this.switchLevel(loop, dispatcher, host)
    // A test its incoming edges decide goes first: the flag fold and the backend read the edges.
    const tests = foldDecidedTests(model, host)
    const flags = foldLoopFlags(model, host, loop)
    // The branches the source packs into operators are written as statements once the backend
    // has written the region: the flag fold and the backend's loop tests read the operators.
    const statements = writeBranchStatements(
      emitVmSwitchRegion(model, { label: this.freshLabel() }).statements,
    )
    const kept = dispatcher.bare.filter((d) => used.has(d.id.name))
    return {
      statements: [
        ...dispatcher.prefix.map((expression) =>
          t.expressionStatement(expression),
        ),
        ...(kept.length ? [t.variableDeclaration('var', kept)] : []),
        ...statements,
      ],
      cases: model.instructionCount,
      tests,
      flags,
    }
  }

  // The loop's replacement statements, or null when it is refused.
  lower(loop, functions) {
    const line = loop.loc
      ? `${loop.loc.start.line}:${loop.loc.start.column}`
      : null
    let record
    try {
      record = accepted(this.replacement(loop, functions))
    } catch (error) {
      record = refused(error, {
        fallback: 'unexpected-exception',
        owners: ['fymodule-frontend', 'vm-switch'],
      })
    }
    if (!record.ok) {
      this.refusals.push({ ...record.diagnostic, line })
      return null
    }
    if (record.result.switched) {
      this.switched.push({ line, ...record.result.switched })
      return record.result.statements
    }
    this.lowered.push({
      line,
      cases: record.result.cases,
      tests: record.result.tests,
      flags: record.result.flags,
    })
    return record.result.statements
  }

  // Post-order: each loop's inner loops are lowered before it. `functions` are the program and
  // the functions around `node`, outermost first.
  rewrite(node, functions) {
    const inner = t.isFunction(node) ? [...functions, node] : functions
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = node[key]
      if (Array.isArray(value))
        node[key] = value.flatMap((item, index) => {
          if (!item) return [item]
          this.ancestors.push({ node, key, index })
          this.rewrite(item, inner)
          const statements = isDispatcherLoop(item) && this.lower(item, inner)
          this.ancestors.pop()
          return statements || [item]
        })
      else if (value && typeof value.type === 'string') {
        this.ancestors.push({ node, key, index: null })
        this.rewrite(value, inner)
        const statements = isDispatcherLoop(value) && this.lower(value, inner)
        this.ancestors.pop()
        if (statements) node[key] = t.blockStatement(statements)
      }
    }
  }
}
