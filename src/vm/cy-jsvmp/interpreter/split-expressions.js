import * as t from '@babel/types'
import { hasEffects, lift } from './lift-values.js'

// Statements a minifier wrote as expressions, taken apart again: a comma sequence is its parts, a `?:` or
// `&&` is an `if`, and an assignment inside another expression is a statement before it. Each rewrite
// keeps what runs and in which order.

const statement = (expression) => t.expressionStatement(expression)
const block = (nodes) => t.blockStatement(nodes)
const not = (node) =>
  t.isUnaryExpression(node, { operator: '!' })
    ? node.argument
    : t.unaryExpression('!', node)

const OPPOSITE = { '===': '!==', '!==': '===', '==': '!=', '!=': '==' }

// The test of the opposite, where a comparison has one of its own.
const opposite = (node) =>
  t.isBinaryExpression(node) && OPPOSITE[node.operator]
    ? t.binaryExpression(OPPOSITE[node.operator], node.left, node.right)
    : not(node)

const assign = (left, right) =>
  statement(t.assignmentExpression('=', t.cloneNode(left), right))

// `a && b && c` as its parts.
const conditions = (node) =>
  t.isLogicalExpression(node, { operator: '&&' })
    ? [...conditions(node.left), ...conditions(node.right)]
    : [node]
const all = (parts) => parts.reduce((a, b) => t.logicalExpression('&&', a, b))

// `if (test) body` whose test does something between its conditions: nested, with that as statements.
function splitTest(test, body) {
  const parts = conditions(test)
  for (const [index, part] of parts.entries()) {
    const { before, node } = lift(part)
    if (before.length === 0) continue
    const rest = splitTest(all([node, ...parts.slice(index + 1)]), body)
    const inner = [...before.flatMap(split), ...rest]
    return index === 0
      ? inner
      : [t.ifStatement(all(parts.slice(0, index)), block(inner))]
  }
  return [t.ifStatement(test, body)]
}

// `(test ? f : g)(a)`, the call two arms end with: a call in each arm, written by `write`. Null for
// any other expression.
function splitCallee(node, write) {
  if (!t.isCallExpression(node) || !t.isConditionalExpression(node.callee))
    return null
  const { test, consequent, alternate } = node.callee
  const arm = (callee) => {
    const call = t.cloneNode({ ...node, callee: t.identifier('callee') })
    call.callee = callee
    return block([write(call)])
  }
  return [t.ifStatement(test, arm(consequent), arm(alternate))]
}

// What an assignment is split into, or null.
function splitAssignment(node) {
  const { operator, left, right } = node
  if (!t.isIdentifier(left)) {
    // The target's parts run before the value.
    const target = lift(left)
    const held = { ...node, left: target.node }
    if (target.before.length > 0) return [...target.before, statement(held)]
    const value = lift(right)
    if (value.before.length === 0 || hasEffects(left)) return null
    const written = value.before.flatMap(({ expression }) =>
      t.isIdentifier(expression.left) ? [expression.left.name] : [null],
    )
    const reads = new Set()
    t.traverseFast(left, (inner) => {
      if (t.isIdentifier(inner)) reads.add(inner.name)
    })
    return written.some((name) => name === null || reads.has(name))
      ? null
      : [...value.before, statement({ ...node, right: value.node })]
  }
  // `a ||= b` and its like may not write at all.
  if (['||=', '&&=', '??='].includes(operator)) return null
  if (operator !== '=' && operator !== '+=') {
    const value = t.binaryExpression(
      operator.slice(0, -1),
      t.cloneNode(left),
      right,
    )
    return [assign(left, value)]
  }
  const { before, node: value } = lift(right)
  // `a += b` reads a before the value, so nothing moves before it.
  if (operator !== '=') return null
  if (before.length > 0)
    return [...before, statement({ ...node, right: value })]
  const calls = splitCallee(right, (call) =>
    statement({ ...node, left: t.cloneNode(left), right: call }),
  )
  if (calls) return calls
  if (!t.isConditionalExpression(right)) return null
  const { test, consequent, alternate } = right
  return [
    t.ifStatement(
      test,
      block([assign(left, consequent)]),
      block([assign(left, alternate)]),
    ),
  ]
}

// One step of taking an expression statement apart; the same single node where there is nothing to do.
function splitOnce(node) {
  const { expression } = node
  if (t.isSequenceExpression(expression))
    return expression.expressions.map(statement)
  if (t.isConditionalExpression(expression)) {
    const { test, consequent, alternate } = expression
    return [
      t.ifStatement(
        test,
        block([statement(consequent)]),
        block([statement(alternate)]),
      ),
    ]
  }
  if (t.isLogicalExpression(expression) && expression.operator !== '??') {
    const { operator, left, right } = expression
    const body = block([statement(right)])
    return [t.ifStatement(operator === '&&' ? left : not(left), body)]
  }
  if (t.isAssignmentExpression(expression))
    return splitAssignment(expression) ?? [node]
  // `--a[b]` alone is `a[b] -= 1`.
  if (
    t.isUpdateExpression(expression) &&
    t.isMemberExpression(expression.argument)
  ) {
    const operator = `${expression.operator[0]}=`
    const one = t.numericLiteral(1)
    const { argument } = expression
    return [statement(t.assignmentExpression(operator, argument, one))]
  }
  // `!function () { ... }()` alone is the call.
  if (
    t.isUnaryExpression(expression) &&
    expression.operator !== 'delete' &&
    t.isCallExpression(expression.argument)
  )
    return [statement(expression.argument)]
  const calls = splitCallee(expression, statement)
  if (calls) return calls
  const callee = t.isCallExpression(expression) && expression.callee
  if (t.isFunctionExpression(callee) && callee.id) {
    const { id, params, body } = callee
    const call = t.callExpression(t.cloneNode(id), expression.arguments)
    return [t.functionDeclaration(id, params, body), statement(call)]
  }
  const { before, node: left } = lift(expression)
  return before.length > 0 ? [...before, statement(left)] : [node]
}

// The expression a statement evaluates once, before anything else it does.
const FIRST = {
  IfStatement: 'test',
  SwitchStatement: 'discriminant',
  ForInStatement: 'right',
  ForOfStatement: 'right',
  ThrowStatement: 'argument',
  ReturnStatement: 'argument',
}

// A loop whose test does something between its conditions, as `{ test, body }` with that in the body, which
// leaves by a `break`; null for any other.
function splitLoopTest({ test, body }) {
  const parts = test ? conditions(test) : []
  const first = parts.findIndex((part) => lift(part).before.length > 0)
  if (first < 0) return null
  const { before, node } = lift(all(parts.slice(first)))
  const leave = t.ifStatement(opposite(node), block([t.breakStatement()]))
  const own = t.isBlockStatement(body) ? body.body : [body]
  const rest = own.filter((n) => !t.isEmptyStatement(n))
  return {
    test: first > 0 ? all(parts.slice(0, first)) : null,
    body: block([...before, leave, ...rest]),
  }
}

// `for (init; test; update) body`: what the `init` does beside the loop's own start goes before it. A
// loop with no more than a start and a test is a `while`.
function splitLoop(node) {
  const { init = null, update = null } = node
  const inits = t.isSequenceExpression(init) ? init.expressions : [init]
  const start = inits.at(-1)
  const split = splitLoopTest(node)
  const { test, body } = split ?? node
  const isScoped = t.isVariableDeclaration(start) && start.kind !== 'var'
  const isBare = !test && !update && start && !isScoped
  if (!split && inits.length === 1 && !isBare) return [node]
  const before = inits.slice(0, -1).map(statement)
  if (t.isForStatement(node) && (test || update || isScoped))
    return [...before, t.forStatement(start, test, update, body)]
  if (start)
    before.push(t.isVariableDeclaration(start) ? start : statement(start))
  return [...before, t.whileStatement(test ?? t.numericLiteral(1), body)]
}

const isComposedChoice = (node) =>
  t.isConditionalExpression(node) &&
  [node.consequent, node.alternate].some((arm) => lift(arm).before.length > 0)

// `var a = (b(), c)` as `b()` and `var a = c`; with work in the arms of a `?:`, as `var a` and an assignment.
function splitDeclaration(node) {
  const values = node.declarations.map(({ init }) => init && lift(init))
  const isSplit = (value) =>
    value && (value.before.length > 0 || isComposedChoice(value.node))
  if (node.kind !== 'var' || !values.some(isSplit)) return [node]
  return node.declarations.flatMap(({ id }, index) => {
    const value = values[index]
    const declare = (init) =>
      t.variableDeclaration('var', [t.variableDeclarator(id, init)])
    if (!value) return [declare(null)]
    return isComposedChoice(value.node)
      ? [...value.before, declare(null), assign(id, value.node)]
      : [...value.before, declare(value.node)]
  })
}

function splitStatement(node) {
  if (t.isExpressionStatement(node)) return splitOnce(node)
  if (t.isVariableDeclaration(node)) return splitDeclaration(node)
  if (t.isForStatement(node) || t.isWhileStatement(node)) return splitLoop(node)
  const key = FIRST[node.type]
  if (!key || !node[key]) return [node]
  // `return void a()` is `a()` and a `return`; a name alone does nothing.
  const returned = t.isReturnStatement(node) && node.argument
  if (t.isUnaryExpression(returned, { operator: 'void' })) {
    const { argument } = returned
    const own = t.isIdentifier(argument) ? [] : [statement(argument)]
    return [...own, t.returnStatement()]
  }
  if (t.isIfStatement(node) && !node.alternate) {
    const parts = splitTest(node.test, node.consequent)
    return parts.length === 1 && parts[0].test === node.test ? [node] : parts
  }
  const { before, node: left } = lift(node[key])
  return before.length > 0 ? [...before, { ...node, [key]: left }] : [node]
}

function split(node) {
  const parts = splitStatement(node)
  return parts.length === 1 && parts[0] === node ? parts : parts.flatMap(split)
}

const isStatements = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((n) => t.isStatement(n))

/** Splits every such statement of the tree in place. */
export function splitExpressions(tree) {
  t.traverseFast(tree, (node) => {
    for (const key of t.VISITOR_KEYS[node.type]) {
      const value = node[key]
      if (isStatements(value)) node[key] = value.flatMap(split)
      else if (t.isStatement(value) && !t.isBlockStatement(value)) {
        const parts = split(value)
        node[key] = parts.length === 1 ? parts[0] : block(parts)
      }
    }
  })
}
