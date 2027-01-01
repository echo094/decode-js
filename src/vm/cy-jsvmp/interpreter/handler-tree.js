import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'

// An interpreter that selects its handler by comparisons instead of a `switch`: a guard, the list of
// all numbers that have a handler, and under it a binary tree of `number < bound` tests.

const refuse = (message) => decline('unknown-operation', message)

const isMinusOne = (node) =>
  t.isUnaryExpression(node, { operator: '-' }) &&
  t.isNumericLiteral(node.argument, { value: 1 })

// `[numbers].indexOf(x) == -1`: the list and x, or null.
function guardTest(node) {
  if (!t.isBinaryExpression(node, { operator: '==' })) return null
  const { left: call, right } = node
  if (!isMinusOne(right) || !t.isCallExpression(call)) return null
  const { callee, arguments: args } = call
  const fits =
    t.isMemberExpression(callee, { computed: false }) &&
    t.isIdentifier(callee.property, { name: 'indexOf' }) &&
    t.isArrayExpression(callee.object) &&
    args.length === 1 &&
    t.isIdentifier(args[0])
  return fits ? { list: callee.object.elements, fetched: args[0].name } : null
}

// Whether the variable holds the next number of a code: `code[position++]`.
function isFetched(scope, name) {
  const init = scope.getBinding(name)?.path.node.init
  return (
    t.isMemberExpression(init, { computed: true }) &&
    t.isUpdateExpression(init.property, { operator: '++', prefix: false })
  )
}

const exits = (node) =>
  t.isBlockStatement(node)
    ? node.body.length > 0 && exits(node.body.at(-1))
    : t.isCompletionStatement(node)

/** The guard of a file's handler tree, `{ path, fn, list, fetched }`, or null when it has none. */
export function findGuard(ast) {
  const found = []
  traverse(ast, {
    IfStatement(path) {
      const test = guardTest(path.node.test)
      const { consequent, alternate } = path.node
      if (!test || !isFetched(path.scope, test.fetched)) return
      if (!alternate && !(exits(consequent) && path.inList)) return
      const fn = path.getFunctionParent()
      const loop = path.findParent((p) => p.isLoop() || p === fn)
      if (fn?.isFunctionDeclaration() && loop !== fn)
        found.push({ path, fn, ...test })
    },
  })
  if (found.length > 1) refuse('The file has several handler trees')
  return found[0] ?? null
}

const listOf = (node) =>
  t.isBlockStatement(node) ? node.body.flatMap(listOf) : node ? [node] : []

// The test `fetched < bound`, as `{ bound, isBelow }`, `isBelow` false for its negation; or null.
function comparison(test, fetched) {
  if (t.isUnaryExpression(test, { operator: '!' })) {
    const inner = comparison(test.argument, fetched)
    return inner && { ...inner, isBelow: !inner.isBelow }
  }
  const fits =
    t.isBinaryExpression(test, { operator: '<' }) &&
    t.isIdentifier(test.left, { name: fetched }) &&
    t.isNumericLiteral(test.right)
  return fits ? { bound: test.right.value, isBelow: true } : null
}

// The comparison a node of the tree makes, as `{ bound, below, above }`, both lists of statements; null for
// a leaf. What stands beside the comparison is a part both sides share, which a minifier wrote once; a
// side that leaves does not reach what comes after.
function branchAt(list, fetched) {
  const at = list.findIndex(
    (node) => t.isIfStatement(node) && comparison(node.test, fetched),
  )
  if (at < 0) return null
  const { test, consequent, alternate } = list[at]
  const copies = (nodes) => nodes.map((node) => t.cloneNode(node))
  const [whenTrue, whenFalse] = [consequent, alternate].map((arm) => [
    ...copies(list.slice(0, at)),
    ...listOf(arm),
    ...(arm && exits(arm) ? [] : copies(list.slice(at + 1))),
  ])
  const { bound, isBelow } = comparison(test, fetched)
  return isBelow
    ? { bound, below: whenTrue, above: whenFalse }
    : { bound, below: whenFalse, above: whenTrue }
}

// The leaves of the tree, each with the numbers of `numbers` that lead to it.
function leavesOf(list, numbers, fetched) {
  const branch = branchAt(list, fetched)
  if (!branch) return [{ list, numbers }]
  const { bound, below, above } = branch
  const lower = numbers.filter((number) => number < bound)
  const higher = numbers.filter((number) => number >= bound)
  return [
    ...leavesOf(below, lower, fetched),
    ...leavesOf(above, higher, fetched),
  ]
}

const keepsFunction = (node) =>
  t.isFunction(node) ||
  t.isReturnStatement(node) ||
  t.isThisExpression(node) ||
  t.isIdentifier(node, { name: 'arguments' })

// The statements of `(function () { ... })()` when they do the same without the function.
function unwrapped(statement) {
  const call = statement.expression
  const callee = t.isCallExpression(call) && call.callee
  const isArrow = t.isArrowFunctionExpression(callee)
  if (!t.isFunctionExpression(callee) && !isArrow) return [statement]
  let needed = callee.params.length + call.arguments.length > 0
  t.traverseFast(callee.body, (node) => {
    if (keepsFunction(node)) needed = true
  })
  if (needed) return [statement]
  return t.isBlockStatement(callee.body)
    ? callee.body.body
    : [t.expressionStatement(callee.body)]
}

const statementsOf = (node) =>
  t.isBlockStatement(node) ? node.body.flatMap(statementsOf) : unwrapped(node)

// A leaf's handler. What is left of a comparison whose sides were the same does nothing.
const handlerAt = (list, fetched) =>
  list
    .filter((node) => !t.isIdentifier(node.expression, { name: fetched }))
    .flatMap(statementsOf)

const clause = (test, statements) =>
  t.switchCase(test, [t.blockStatement(statements), t.breakStatement()])

/** Writes the tree as the `switch` it was made from, a case for each number, then the default; returns it. */
export function restoreSwitch({ path, list, fetched }) {
  const numbers = list
    .filter((node) => !t.isNullLiteral(node))
    .map((node) =>
      t.isNumericLiteral(node)
        ? node.value
        : refuse('The guard lists something other than numbers'),
    )
  const { consequent, alternate } = path.node
  // Without an `else`, the tree is what follows the guard.
  const tree = alternate
    ? listOf(alternate)
    : path.container.splice(path.key + 1)
  const leaves = leavesOf(tree.flatMap(listOf), numbers, fetched)
  // Two neighbours that do the same have one leaf in a minified file.
  if (leaves.some((leaf) => leaf.numbers.length === 0))
    refuse('The handler tree has a handler no number leads to')
  const cases = leaves.flatMap(({ list: own, numbers: [last, ...others] }) => [
    ...others.map((number) => t.switchCase(t.numericLiteral(number), [])),
    clause(t.numericLiteral(last), handlerAt(own, fetched)),
  ])
  cases.push(clause(null, statementsOf(consequent)))
  const dispatch = t.switchStatement(t.identifier(fetched), cases)
  path.container[path.key] = dispatch
  return dispatch
}
