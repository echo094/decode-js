import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { isSwitchedLoop } from '../dispatcher/slot-switch.js'
import { lowerSwitchedLoop } from './loops.js'
import { childNodes } from '../syntax/walks.js'

// A frame's statements as control. A statement naming no register is a `js-block` as written,
// unless control leaves it (a `return`, or a `break` or `continue` whose target lies outside it);
// the rest is lowered to branches and jumps:
//
// - `if`, `while`, `do … while`, `for` (a `var` or an expression first), blocks, labels.
// - `break` and `continue`: a jump to the target's exit or continue point, after a `handler-pop`
//   for each `try` body the jump leaves.
// - `try { B } catch (e) { C }`: the island lowering's protocol, `catch-setup` to C with the
//   caught value in the try's own register (the record's, never a temporary; the catch parameter,
//   each read of its binding that register),
//   then B, a `handler-pop` and a jump past C; a throw in B enters C with the handler gone.
//
// A switched loop is the state walk's (`loops.js`). `finally`, a `return` inside a `try` body and
// any other `switch` refuse.

const { decline } = declines('fymodule-frontend')

const refuse = (detail) => decline('slot-program-statement', detail)

const LOOPS = new Set([
  'WhileStatement',
  'DoWhileStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
])

// Whether control may leave `node` other than by falling through or throwing: a `return`, or a
// `break` or `continue` whose target is outside it.
export function leaves(node) {
  let found = false
  const visit = (child, labels, loops, breakables) => {
    if (found || t.isFunction(child)) return
    if (t.isReturnStatement(child)) found = true
    if (t.isBreakStatement(child))
      found = child.label ? !labels.has(child.label.name) : breakables === 0
    if (t.isContinueStatement(child))
      found = child.label ? !labels.has(child.label.name) : loops === 0
    if (found) return
    const inner = t.isLabeledStatement(child)
      ? new Set([...labels, child.label.name])
      : labels
    const loop = LOOPS.has(child.type) ? 1 : 0
    const breakable = loop || t.isSwitchStatement(child) ? 1 : 0
    for (const item of childNodes(child))
      visit(item, inner, loops + loop, breakables + breakable)
  }
  visit(node, new Set(), 0, 0)
  return found
}

/** The statement lowering of one frame, over its expression lowering. */
export class StatementLowering {
  constructor(program, frame, values) {
    this.program = program
    this.frame = frame
    this.values = values
    this.cases = program.cases
    // The enclosing targets, innermost last: `{ labels, exit, next, loop, depth }`; `depth` the
    // try bodies open where the target stands.
    this.targets = []
    this.depth = 0
    this.arrays = new Set(frame.arrays.map(({ name }) => name))
  }

  // A straight run of statements written as they stand is one `js-block`, as a loop's region model
  // holds a state's host code: a first-pass flag's `F && update; F = 1;` is one head for the flag
  // fold to read.
  list(statements) {
    let run = []
    const flush = () => {
      if (run.length)
        this.cases.emit({
          kind: 'js-block',
          statements: run.map((node) => t.cloneNode(node, true)),
        })
      run = []
    }
    for (const statement of statements) {
      if (this.asWritten(statement)) run.push(statement)
      else {
        flush()
        this.statement(statement)
      }
    }
    flush()
  }

  // A statement naming no register that control does not leave, written as it stands (no `var`,
  // empty statement or function declaration, which `host` treats on their own).
  asWritten(node) {
    return (
      this.isHost(node) &&
      !t.isVariableDeclaration(node, { kind: 'var' }) &&
      !t.isEmptyStatement(node) &&
      !t.isFunctionDeclaration(node)
    )
  }

  isHost(node) {
    return (
      !this.program.namesRegister(node) &&
      !leaves(node) &&
      !t.isThrowStatement(node)
    )
  }

  statement(node, labels = []) {
    if (this.isHost(node)) return this.host(node)
    switch (node.type) {
      case 'ExpressionStatement':
        return this.values.effect(node.expression)
      case 'VariableDeclaration':
        return this.declaration(node)
      case 'ReturnStatement':
      case 'ThrowStatement':
        return this.completion(node)
      case 'BlockStatement':
        if (
          node.body.some(
            (item) => t.isVariableDeclaration(item) && item.kind !== 'var',
          )
        )
          refuse('A block declaring a lexical name')
        return this.labeled(labels, () => this.list(node.body))
      case 'EmptyStatement':
        return undefined
      case 'IfStatement':
        return this.labeled(labels, () => this.conditional(node))
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
        return this.loop(node, labels)
      case 'LabeledStatement':
        return this.statement(node.body, [...labels, node.label.name])
      case 'BreakStatement':
      case 'ContinueStatement':
        return this.jump(node)
      case 'TryStatement':
        return this.labeled(labels, () => this.attempt(node))
      default:
        return refuse(`A statement form not lowered: ${node.type}`)
    }
  }

  // A statement naming no register that control does not leave: as written.
  host(node) {
    if (t.isEmptyStatement(node)) return undefined
    if (t.isVariableDeclaration(node, { kind: 'var' }))
      return this.declaration(node)
    if (t.isFunctionDeclaration(node)) refuse('A function declaration')
    return this.cases.emit({
      kind: 'js-block',
      statements: [t.cloneNode(node, true)],
    })
  }

  completion(node) {
    if (t.isReturnStatement(node) && this.depth > 0)
      refuse('A return inside a try body')
    const source = this.values.value(
      node.argument ?? t.unaryExpression('void', t.numericLiteral(0)),
    )
    this.cases.emit({
      kind: t.isReturnStatement(node) ? 'return' : 'throw',
      source,
    })
  }

  // A `var`: its names are declared at the head; each initializer naming a register is a write
  // where it stands, any other stays its declarator where it stands (`var x = V;`, the source's
  // shape, which the outer function's prelude is read by), the slot array's own declarator nothing.
  declaration(node) {
    if (node.kind !== 'var') refuse(`A ${node.kind} declaration`)
    for (const declarator of node.declarations) {
      if (!t.isIdentifier(declarator.id)) refuse('A destructuring declaration')
      if (!declarator.init || this.arrays.has(declarator.id.name)) continue
      if (this.program.namesRegister(declarator.init)) {
        const write = t.assignmentExpression(
          '=',
          t.cloneNode(declarator.id),
          declarator.init,
        )
        // The write's identifier is the declarator's own binding.
        this.program.parents.set(write.left, declarator)
        this.program.naming.add(write)
        this.values.effect(write)
      } else
        this.cases.emit({
          kind: 'js-block',
          statements: [
            t.variableDeclaration('var', [t.cloneNode(declarator, true)]),
          ],
        })
    }
  }

  // A statement its labels name: a `break` of one goes past it.
  labeled(labels, body) {
    if (labels.length === 0) return body()
    const exit = this.cases.label()
    this.targets.push({ labels, exit, depth: this.depth })
    body()
    this.targets.pop()
    this.cases.place(exit)
  }

  // Branches on `node`'s value: to `label` when it is falsy (`when` 'false') or truthy.
  test(node, when, label) {
    const mark = this.values.mark()
    const condition = this.values.value(node)
    this.cases.branch(condition, when, label)
    this.values.release(mark)
  }

  conditional(node) {
    const otherwise = this.cases.label()
    const end = this.cases.label()
    this.test(node.test, 'false', otherwise)
    this.statement(node.consequent)
    if (node.alternate) this.cases.jump(end)
    this.cases.place(otherwise)
    if (node.alternate) {
      this.statement(node.alternate)
      this.cases.place(end)
    }
  }

  loop(node, labels) {
    if (isSwitchedLoop(node)) return lowerSwitchedLoop(this, node)
    const head = this.cases.label()
    const next = this.cases.label()
    const exit = this.cases.label()
    if (t.isForStatement(node) && node.init) {
      if (t.isVariableDeclaration(node.init)) this.declaration(node.init)
      else this.values.effect(node.init)
    }
    this.targets.push({ labels, exit, next, loop: true, depth: this.depth })
    if (t.isDoWhileStatement(node)) {
      this.cases.place(head)
      this.statement(node.body)
      this.cases.place(next)
      this.test(node.test, 'true', head)
    } else {
      this.cases.place(head)
      if (node.test) this.test(node.test, 'false', exit)
      this.statement(node.body)
      this.cases.place(next)
      if (t.isForStatement(node) && node.update) this.values.effect(node.update)
      this.cases.jump(head)
    }
    this.targets.pop()
    this.cases.place(exit)
  }

  // A `break` or `continue`: the handlers of the try bodies it leaves popped, then the jump.
  jump(node) {
    const name = node.label?.name
    const isBreak = t.isBreakStatement(node)
    const target = this.targets.findLast((item) =>
      name ? item.labels.includes(name) && (isBreak || item.loop) : item.loop,
    )
    if (!target) refuse(`A ${node.type} with no target`)
    for (let depth = this.depth; depth > target.depth; depth--)
      this.cases.emit({ kind: 'handler-pop' })
    this.cases.jump(isBreak ? target.exit : target.next)
  }

  attempt(node) {
    if (node.finalizer) refuse('A try with a finally')
    const caught = this.cases.label()
    const join = this.cases.label()
    const exception = this.program.catchRegister(node)
    const { param } = node.handler
    if (param && !t.isIdentifier(param)) refuse('A destructuring catch')
    if (param) this.program.bindCatch(node.handler, this.frame, exception)
    this.cases.emitTo(caught, {
      kind: 'catch-setup',
      target: null,
      exceptionRegister: exception,
    })
    this.depth++
    this.statement(node.block)
    this.depth--
    this.cases.emit({ kind: 'handler-pop' })
    this.cases.jump(join)
    this.cases.place(caught)
    this.statement(node.handler.body)
    this.cases.place(join)
  }
}
