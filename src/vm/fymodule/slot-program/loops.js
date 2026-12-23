import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { isSwitchedLoop, readSwitchedLoop } from '../dispatcher/slot-switch.js'
import { StateWalk } from '../dispatcher/state-walk.js'
import { nodesUnder } from '../syntax/walks.js'

// A switched loop of a frame, by the shared state walk (`state-walk.js`) with a slot sink: the walk
// owns the control (the pending state, the transfers, the joins, the entry dispatch) and hands
// the sink each run of statements, each value it tests and the loop's exit. The sink lowers a run
// through the frame's statement lowering and a value through its expression lowering; the exit is
// a jump past the loop. The walk specializes clones of the states' statements, which the program
// adopts before they are lowered.

const { decline } = declines('fymodule-frontend')

class SlotSink {
  constructor(statements, loop, exit) {
    this.statements = statements
    this.program = statements.program
    this.cases = statements.cases
    this.values = statements.values
    this.loop = loop
    this.exitLabel = exit
  }

  get nextPc() {
    return this.cases.nextPc
  }

  emit(operation) {
    if (operation.kind === 'return' && this.statements.depth > 0)
      decline('slot-program-statement', 'A return inside a try body')
    return this.cases.emit(operation)
  }

  run(statements) {
    for (const statement of statements) this.program.adopt(statement, this.loop)
    this.statements.list(statements)
  }

  value(node) {
    this.program.adopt(node, this.loop)
    return this.values.value(node)
  }

  temporary() {
    return this.values.temporary()
  }

  exit() {
    return this.cases.jump(this.exitLabel)
  }
}

// The labels around `loop` that end where it ends: each step up a label, the last statement of a
// block, or a try's block or catch clause, whose end runs on to the end of the step above.
function exitLabels(loop, parents) {
  const labels = new Set()
  let child = loop
  for (
    let node = parents.get(loop);
    node;
    child = node, node = parents.get(node)
  ) {
    if (t.isLabeledStatement(node)) labels.add(node.label.name)
    else if (t.isBlockStatement(node)) {
      if (node.body.at(-1) !== child) break
    } else if (
      !t.isCatchClause(node) &&
      !(
        t.isTryStatement(node) &&
        (node.block === child || node.handler === child)
      )
    )
      break
  }
  return labels
}

/**
 * Checks, on the program as written (before any state is cloned), that each switched loop's state
 * is a slot used nowhere outside its loop: the walk drops its writes.
 */
export function checkSwitchedStates(program) {
  const loops = []
  t.traverseFast(program.record.root, (node) => {
    if (isSwitchedLoop(node)) loops.push(node)
  })
  for (const loop of loops) {
    const state = program.slotByScope(readSwitchedLoop(loop).state, loop)
    if (!state)
      decline(
        'switched-state',
        'The switched loop state is no slot of the program',
      )
    const inside = new Set(nodesUnder(loop))
    for (const [member, found] of program.members)
      if (
        found.frame === state.frame &&
        found.register === state.register &&
        !inside.has(member)
      )
        decline('state-escapes', 'The program uses the state outside its loop')
  }
}

/**
 * Lowers the switched loop `loop` of the frame `statements` lowers: its init's other writes, then
 * the walk from a jump to its start, its exit past it.
 */
export function lowerSwitchedLoop(statements, loop) {
  const { program, cases, values } = statements
  const dispatcher = readSwitchedLoop(loop)
  const mark = values.mark()
  for (const expression of dispatcher.prefix) values.effect(expression)
  const entry = { kind: 'jump', target: null }
  cases.emit(entry)
  const exit = cases.label()
  const sink = new SlotSink(statements, loop, exit)
  entry.target = new StateWalk(
    dispatcher,
    exitLabels(loop, program.parents),
    sink,
  ).build()
  cases.place(exit)
  values.release(mark)
}
