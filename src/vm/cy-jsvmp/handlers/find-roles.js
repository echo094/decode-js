import * as t from '@babel/types'
import { requireValue } from '../refusal/refusal.js'

// The names the interpreter's own function gives to the things handlers work on.

// Every value a variable of the function is given: its declaration and its assignments.
function valuesOf(binding) {
  const writes = binding.constantViolations.map((path) =>
    path.isVariableDeclarator() ? path.node.init : path.node.right,
  )
  const init = binding.path.isVariableDeclarator() && binding.path.node.init
  return [init, ...writes].filter(Boolean)
}

/**
 * The name of each role. The scope parameter is the receiver register: handlers overwrite it with
 * the object of the last read. Two variables start from it: the current scope, and `this`, which
 * may also start from a parameter of its own.
 */
export function findRoles({ fn, pool, parameters }) {
  const names = fn.node.params.map((parameter) => parameter.name)
  const receiver = names[parameters.scope]
  const bindings = Object.values(fn.scope.bindings)
  const isName = (node, accepts) => t.isIdentifier(node) && accepts(node.name)
  const started = bindings.filter((binding) =>
    valuesOf(binding).some((node) => isName(node, (n) => n === receiver)),
  )
  const other = (name) => names.includes(name) && name !== receiver
  const own = (binding) => valuesOf(binding).some((node) => isName(node, other))
  const single = (list, what) =>
    requireValue(
      list.length === 1 && list[0].identifier.name,
      'unknown-operation',
      `The interpreter's ${what} is not found`,
    )
  const outer = Object.values(fn.parentPath.scope.getAllBindings())
  return {
    interpreter: fn.node.id.name,
    parameters: names,
    receiver,
    stack: names[parameters.stack],
    code: names[parameters.code],
    position: names[parameters.position],
    scope: single(
      started.filter((binding) => !own(binding)),
      'scope variable',
    ),
    self: single(started.filter(own), 'this variable'),
    pool: outer.find((binding) => binding.path.node.init === pool).identifier
      .name,
    helpers: chainWriters(fn),
    switching: findSwitching(fn),
  }
}

// What makes the interpreter count towards the next switch between tasks: `{ name, value }` of the test
// before the only thing it counts, or null where it has no tasks.
function findSwitching(fn) {
  const tests = []
  t.traverseFast(fn.node.body, (node) => {
    if (!t.isIfStatement(node) || node.alternate) return
    const { test, consequent } = node
    const [only, ...others] = consequent.body ?? [consequent]
    if (
      others.length === 0 &&
      t.isBinaryExpression(test, { operator: '===' }) &&
      t.isIdentifier(test.left) &&
      t.isNumericLiteral(test.right) &&
      t.isAssignmentExpression(only?.expression, { operator: '+=' }) &&
      t.isNumericLiteral(only.expression.right, { value: 1 })
    )
      tests.push({ name: test.left.name, value: test.right.value })
  })
  return tests.length === 1 ? tests[0] : null
}

// `target[key] = value` of a function's own three parameters, inside a loop.
function writesItsParameters(node) {
  const [target, key, value] = node.params.map((p) => p.name)
  let loops = false
  let writes = false
  t.traverseFast(node.body, (inner) => {
    if (t.isLoop(inner)) loops = true
    if (
      t.isAssignmentExpression(inner, { operator: '=' }) &&
      t.isMemberExpression(inner.left, { computed: true }) &&
      t.isIdentifier(inner.left.object, { name: target }) &&
      t.isIdentifier(inner.left.property, { name: key }) &&
      t.isIdentifier(inner.right, { name: value })
    )
      writes = true
  })
  return loops && writes
}

// The interpreter's nested functions that write a name where the scope chain owns it.
function chainWriters(fn) {
  return fn.node.body.body
    .filter((node) => t.isFunctionDeclaration(node) && node.params.length === 3)
    .filter(writesItsParameters)
    .map((node) => node.id.name)
}
