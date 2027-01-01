import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'
import { findRoles } from './find-roles.js'
import { evaluateHandler } from './evaluate-handler.js'
import { straightOperation } from './straight-operations.js'
import { loopingOperation } from './looping-operations.js'

const flat = (statements) =>
  statements.flatMap((node) =>
    t.isBlockStatement(node) ? flat(node.body) : [node],
  )

const leaves = (node) =>
  t.isBreakStatement(node) ||
  t.isReturnStatement(node) ||
  t.isThrowStatement(node)

// The statements that run for a case: its own and those it falls into, up to the first that leaves
// the `switch`. A `break` is the end itself; a `return` or `throw` is part of what the handler does.
function handlerOf(cases, index) {
  const statements = []
  for (let at = index; at < cases.length; at++)
    for (const statement of flat(cases[at].consequent)) {
      if (t.isBreakStatement(statement)) return statements
      statements.push(statement)
      if (leaves(statement)) return statements
    }
  return statements
}

function readOperation(statements, roles) {
  // The one operation that does nothing is a `debugger`, which a minifier may take out of its handler.
  if (statements.length === 0) return { kind: 'debugger', operands: 0 }
  const straight = evaluateHandler(statements, roles)
  const operation = straight && straightOperation(straight)
  return operation
    ? { ...operation, operands: straight.operands }
    : loopingOperation(statements, roles)
}

// A caught exception reaches the catch parameter through one register: an operation that stores
// another register is not that operation.
function checkCaught(operations) {
  const all = [...operations.values()]
  const kept = all.find((operation) => operation?.kind === 'try')?.register
  for (const [number, operation] of operations)
    if (operation?.kind === 'assign-caught' && operation.register !== kept)
      operations.set(number, null)
}

/**
 * What each number of the input's code does, read from the handler the input holds for it:
 * a Map from number to operation, `{ kind, operands, ... }`, or to null where the handler is none
 * the frontend knows. A number that has no handler ends the function, returning its value; the
 * `switch` must have the default case that does so.
 */
export function readHandlers(interpreter) {
  const { cases } = interpreter.dispatch.node
  const roles = {
    ...findRoles(interpreter),
    registers: new Set(Object.keys(interpreter.fn.scope.bindings)),
  }
  const operations = new Map()
  cases.forEach(({ test }, index) => {
    if (!test) return
    if (!t.isNumericLiteral(test))
      decline('unknown-operation', 'A handler is not selected by a number')
    operations.set(test.value, readOperation(handlerOf(cases, index), roles))
  })
  const other = cases.findIndex(({ test }) => !test)
  const last = other < 0 ? null : handlerOf(cases, other).at(-1)
  if (!t.isReturnStatement(last) || !last.argument)
    decline('unknown-operation', 'A number without a handler does not return')
  checkCaught(operations)
  return operations
}
