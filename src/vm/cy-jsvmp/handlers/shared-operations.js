import * as t from '@babel/types'

// The operations of functions that run in the shared array. One interpreter run goes on through a call of
// such a function: its state is kept on a list and replaced. Each is known by which of the state it
// keeps, replaces or puts back.

const assignments = (nodes) =>
  nodes.filter((node) => t.isAssignmentExpression(node, { operator: '=' }))

// What a role's variable is given, when exactly one statement gives it something.
function given(nodes, name) {
  const writes = assignments(nodes).filter((node) =>
    t.isIdentifier(node.left, { name }),
  )
  return writes.length === 1 ? writes[0].right : null
}

const isStackCall = (node, stack, method) =>
  t.isCallExpression(node) &&
  t.isIdentifier(node.callee.object, { name: stack }) &&
  t.isIdentifier(node.callee.property, { name: method })

/** The string a loop of the handler stops at when it is popped, or undefined. */
export function markerOf(nodes) {
  const tests = nodes.filter(
    (node) =>
      t.isIfStatement(node) &&
      t.isBinaryExpression(node.test, { operator: '===' }) &&
      t.isStringLiteral(node.test.right) &&
      node.consequent.body?.length === 1 &&
      t.isBreakStatement(node.consequent.body[0]),
  )
  return tests.length === 1 ? tests[0].test.right.value : undefined
}

// Keeps the code, the position, the stack and the scope in one record.
function saveCaller(nodes, { code, position, stack, scope }) {
  const keeps = nodes.some((node) => {
    if (!t.isObjectExpression(node)) return false
    const kept = node.properties.map(({ value }) => value?.name)
    return [code, position, stack, scope].every((name) => kept.includes(name))
  })
  return keeps ? { kind: 'save-caller', operands: 0 } : null
}

// Goes on in another array, at the place the popped function names and with it as the scope.
function enterShared(nodes, { code, position, stack, scope }) {
  const place = given(nodes, position)
  const enters =
    t.isIdentifier(given(nodes, code)) &&
    t.isMemberExpression(place) &&
    t.isIdentifier(given(nodes, scope), { name: place.object.name }) &&
    !given(nodes, stack)
  return enters ? { kind: 'enter-shared', operands: 0 } : null
}

// Pops the values down to a marker and does nothing with them.
function dropArguments(nodes) {
  const marker = markerOf(nodes)
  const drops = nodes.some(
    (node) =>
      t.isWhileStatement(node) &&
      node.body.body?.length === 2 &&
      t.isAssignmentExpression(node.body.body[0].expression) &&
      t.isIfStatement(node.body.body[1]),
  )
  return drops && marker !== undefined
    ? { kind: 'drop-arguments', marker, operands: 0 }
    : null
}

// Takes the code, the position and the scope back from a record, and pushes the result.
function restoreCaller(nodes, { code, position, stack, scope }) {
  const back = [code, scope].map((name) => given(nodes, name))
  const restores =
    back.every((node) => t.isMemberExpression(node)) &&
    given(nodes, position) &&
    nodes.some((node) => isStackCall(node, stack, 'push'))
  return restores ? { kind: 'restore-caller', operands: 0 } : null
}

// Pops the values down to a marker into a list and pushes that: the arguments of a task.
function collectArguments(nodes, { stack }) {
  const marker = markerOf(nodes)
  const collects =
    nodes.some((node) => t.isWhileStatement(node)) &&
    nodes.some((node) => isStackCall(node, stack, 'push'))
  return collects && marker !== undefined
    ? { kind: 'collect-arguments', marker, operands: 0 }
    : null
}

// Keeps three values of the stack in a record: the stack, the place and the scope of a task.
function addTask(nodes, { stack }) {
  const kept = nodes.filter(
    (node) =>
      t.isCallExpression(node) &&
      t.isIdentifier(node.callee.property, { name: 'push' }) &&
      isStackCall(node.arguments[0], stack, 'pop'),
  )
  return kept.length === 3 ? { kind: 'add-task', operands: 0 } : null
}

// Goes on in another array, with the place, the stack and the scope of a record.
function enterTasks(nodes, { code, position, stack, scope }) {
  const enters =
    t.isIdentifier(given(nodes, code)) &&
    [position, stack, scope].every((name) =>
      t.isMemberExpression(given(nodes, name)),
    )
  return enters ? { kind: 'enter-tasks', operands: 0 } : null
}

// Writes the variable that turns switching between tasks on and off, and nothing else.
function setSwitching(nodes, { switching }) {
  const [write, ...others] = assignments(nodes)
  const sets =
    switching &&
    others.length === 0 &&
    t.isIdentifier(write?.left, { name: switching.name }) &&
    t.isNumericLiteral(write.right) &&
    !nodes.some((node) => t.isCallExpression(node))
  return sets
    ? {
        kind: 'set-switching',
        on: write.right.value === switching.value,
        operands: 0,
      }
    : null
}

export const SHARED_READERS = [
  saveCaller,
  enterShared,
  dropArguments,
  restoreCaller,
  collectArguments,
  addTask,
  enterTasks,
  setSwitching,
]
