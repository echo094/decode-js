import * as t from '@babel/types'
import { SHARED_READERS, markerOf } from './shared-operations.js'

// The operations whose handlers loop, build functions or re-enter the interpreter. Each is known by
// the one thing it cannot do its work without.

function nodesOf(statements) {
  const nodes = []
  for (const statement of statements)
    t.traverseFast(statement, (node) => {
      nodes.push(node)
    })
  return nodes
}

const isCallOf = (node, name) =>
  t.isCallExpression(node) && t.isIdentifier(node.callee, { name })

const reenters = (node, { interpreter }) =>
  nodesOf([node]).some((inner) => isCallOf(inner, interpreter))

const isScopeWrite = (node, { scope }) =>
  t.isAssignmentExpression(node, { operator: '=' }) &&
  t.isMemberExpression(node.left, { computed: true }) &&
  t.isIdentifier(node.left.object, { name: scope })

// Stores functions that run the interpreter in the current scope. They are created first of all, when
// the receiver is still the scope it started as, so a store on it is the same. The names are popped until
// the stack is empty or, where there is one, down to a marker.
function createClosures(nodes, roles) {
  const stores = nodes.some(
    (node) =>
      (isScopeWrite(node, roles) ||
        isScopeWrite(node, { scope: roles.receiver })) &&
      t.isFunctionExpression(node.right) &&
      reenters(node.right, roles),
  )
  if (!stores) return null
  const marker = markerOf(nodes)
  const operation = { kind: 'create-closures', operands: 0 }
  return marker === undefined ? operation : { ...operation, marker }
}

// Stores an element of the call's arguments in the current scope.
function bindArguments(nodes, roles) {
  const { parameters, stack, code, receiver, position } = roles
  const known = [stack, code, receiver, position]
  const stores = nodes.some(
    (node) =>
      isScopeWrite(node, roles) &&
      t.isMemberExpression(node.right, { computed: true }) &&
      t.isIdentifier(node.right.object) &&
      parameters.includes(node.right.object.name) &&
      !known.includes(node.right.object.name),
  )
  return stores ? { kind: 'bind-arguments', operands: 0 } : null
}

// Applies a function to the receiver.
function call(nodes, { receiver }) {
  const applies = nodes.some(
    (node) =>
      t.isCallExpression(node) &&
      t.isIdentifier(node.callee.property, { name: 'apply' }) &&
      t.isIdentifier(node.arguments[0], { name: receiver }),
  )
  return applies ? { kind: 'call', operands: 1 } : null
}

// Constructs with a list of arguments.
function construct(nodes) {
  const constructs = nodes.some(
    (node) =>
      t.isNewExpression(node) &&
      node.arguments.length === 1 &&
      t.isSpreadElement(node.arguments[0]),
  )
  return constructs ? { kind: 'construct', operands: 1 } : null
}

// Lists an object's keys in the current scope, under a name made of a prefix and the operand.
function listKeys(nodes, roles) {
  const enumerates = nodes.some((node) => t.isForInStatement(node))
  const store = nodes.find(
    (node) =>
      isScopeWrite(node, roles) &&
      t.isBinaryExpression(node.left.property, { operator: '+' }) &&
      t.isStringLiteral(node.left.property.left),
  )
  return enumerates && store
    ? {
        kind: 'list-keys',
        prefix: store.left.property.left.value,
        operands: 1,
      }
    : null
}

// Moves the position inside a loop, after a loose comparison: the jump table of a `switch`.
function selectCase(nodes, { position }) {
  const loops = nodes.filter((node) => t.isLoop(node))
  const selects = loops.some((loop) => {
    const inner = nodesOf([loop.body])
    const moves = inner.some(
      (node) =>
        t.isAssignmentExpression(node, { operator: '+=' }) &&
        t.isIdentifier(node.left, { name: position }),
    )
    return (
      moves &&
      inner.some((node) => t.isBinaryExpression(node, { operator: '==' }))
    )
  })
  return selects ? { kind: 'select-case', operands: 1 } : null
}

// Runs the interpreter in a `try` with a handler and a finalizer that run it too. The handler keeps
// the exception in a register, which the operation storing the catch parameter reads.
function runProtected(nodes, roles) {
  const statement = nodes.find(
    (node) =>
      t.isTryStatement(node) &&
      node.handler &&
      node.finalizer &&
      [node.block, node.handler, node.finalizer].every((part) =>
        reenters(part, roles),
      ),
  )
  const keeps = statement?.handler.body.body.find(
    ({ expression }) =>
      t.isAssignmentExpression(expression, { operator: '=' }) &&
      t.isIdentifier(expression.right, {
        name: statement.handler.param?.name,
      }),
  )
  return keeps
    ? {
        kind: 'try',
        register: keeps.expression.left.name,
        operands: 3,
      }
    : null
}

const READERS = [
  createClosures,
  bindArguments,
  call,
  construct,
  listKeys,
  selectCase,
  runProtected,
  ...SHARED_READERS,
]

// The operands a handler reads, or null when one is read in a loop, where their number would depend
// on the run.
function countOperands(nodes, { code }) {
  const isFetch = (node) =>
    t.isMemberExpression(node, { computed: true }) &&
    t.isIdentifier(node.object, { name: code }) &&
    t.isUpdateExpression(node.property)
  const looped = nodes
    .filter((node) => t.isLoop(node))
    .some((loop) => nodesOf([loop]).some(isFetch))
  return looped ? null : nodes.filter(isFetch).length
}

/** The one operation these statements can be, or null when none or several fit. */
export function loopingOperation(statements, roles) {
  const nodes = nodesOf(statements)
  const fits = READERS.map((read) => read(nodes, roles)).filter(Boolean)
  if (fits.length !== 1) return null
  return countOperands(nodes, roles) === fits[0].operands ? fits[0] : null
}
