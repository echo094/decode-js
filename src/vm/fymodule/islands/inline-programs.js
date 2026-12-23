import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { childNodes } from '../syntax/walks.js'

// After vm-switch: each island program written in place of its call. The backend writes a program
// as the program's IIFE holding its root function and the root's one call, `(function () {
// function F() { S } F(); })()`; on the sample, S is itself one call of a function the island
// makes, `(function () { S'; return void 0; })();`. Each call takes no argument and its value,
// `undefined`, is discarded where the call stands, so running the innermost body there does what
// the call did, once nothing in it belongs to a function it leaves: no declaration that function's
// scope would hold, no `return`, `this`, `arguments` or `new.target` of it, no label. The host
// statement is split around the call; a discarded `x && (…)` holding it becomes `if (x) {…}`, a
// discarded `x || (…)` `if (!x) {…}`. A program that fails any condition stays as it is.

const returnsUndefined = (statement) =>
  t.isReturnStatement(statement) &&
  t.isUnaryExpression(statement.argument, { operator: 'void' }) &&
  t.isNumericLiteral(statement.argument.argument)

const plainFunction = (node) =>
  t.isFunctionExpression(node) &&
  !node.id &&
  !node.params.length &&
  !node.async &&
  !node.generator &&
  !node.body.directives.length

const callOf = (statement, name) =>
  t.isExpressionStatement(statement) &&
  t.isCallExpression(statement.expression) &&
  !statement.expression.arguments.length &&
  t.isIdentifier(statement.expression.callee, { name })

// Whether `node` itself belongs to the function its body leaves: a declaration that function's
// scope would hold (a `var`, a function declaration, which sloppy code hoists; a `let`, `const`
// at the body's top; a class), a `return` (outside an arrow), `this`, `arguments`, `new.target`, a
// label.
function ownedByFunction(node, top, inArrow) {
  if (t.isFunctionDeclaration(node) || t.isClassDeclaration(node)) return true
  if (t.isVariableDeclaration(node)) return node.kind === 'var' || top
  if (t.isReturnStatement(node)) return !inArrow
  return (
    t.isThisExpression(node) ||
    t.isMetaProperty(node) ||
    t.isLabeledStatement(node) ||
    t.isIdentifier(node, { name: 'arguments' })
  )
}

// Whether nothing under `node`, run in place of the function's body, belongs to that function. A
// nested function other than an arrow owns what is under it; an arrow shares `this`, `arguments`
// and `new.target`.
function ownsNothing(node, top, inArrow = false) {
  if (ownedByFunction(node, top, inArrow)) return false
  if (t.isFunction(node) && !t.isArrowFunctionExpression(node)) return true
  const arrow = inArrow || t.isArrowFunctionExpression(node)
  return childNodes(node).every((child) => ownsNothing(child, false, arrow))
}

// The statements of `block` but a final `return void 0`, and, while those are one call of a plain
// function expression as a statement, that function's.
function ownBody(block) {
  let body = block.body.slice()
  for (;;) {
    if (returnsUndefined(body[body.length - 1])) body.pop()
    const [only, ...rest] = body
    if (rest.length || !t.isExpressionStatement(only)) return body
    const call = only.expression
    if (!t.isCallExpression(call) || call.arguments.length) return body
    if (!plainFunction(call.callee)) return body
    body = call.callee.body.body.slice()
  }
}

// The statements a program's call runs, or null when its wrappers are not the backend's two: the
// program's IIFE, holding the root function and its one call.
function programBody(call) {
  const outer = call.callee
  if (call.arguments.length || !plainFunction(outer)) return null
  const [root, run, ...rest] = outer.body.body
  if (rest.length || !t.isFunctionDeclaration(root)) return null
  if (root.params.length || root.async || root.generator) return null
  if (root.body.directives.length || !callOf(run, root.id.name)) return null
  // The root's name is read by its one call only: its body never reaches it.
  let named = 0
  t.traverseFast(outer.body, (node) => {
    if (t.isIdentifier(node, { name: root.id.name })) named++
  })
  if (named !== 2) return null
  const body = ownBody(root.body)
  return body.every((statement) => ownsNothing(statement, true)) ? body : null
}

const asStatement = (expressions) =>
  expressions.length
    ? [
        t.expressionStatement(
          expressions.length === 1
            ? expressions[0]
            : t.sequenceExpression(expressions),
        ),
      ]
    : []

// The statements that replace the host statement of the call at `path`, which runs `body`, with
// that statement's path; null where the call's value may be read. Each level climbed discards its
// value: an element of a sequence, the right side of `&&` or `||`, the operand of `!` or `void`.
function placed(path, body) {
  let statements = body
  let at = path
  for (;;) {
    const parent = at.parentPath
    if (
      parent.isUnaryExpression({ operator: '!' }) ||
      parent.isUnaryExpression({ operator: 'void' })
    ) {
      at = parent
      continue
    }
    if (parent.isSequenceExpression()) {
      const items = parent.node.expressions
      const index = at.key
      statements = [
        ...asStatement(items.slice(0, index)),
        ...statements,
        ...asStatement(items.slice(index + 1)),
      ]
      at = parent
      continue
    }
    if (parent.isLogicalExpression() && at.key === 'right') {
      const { operator, left } = parent.node
      if (operator !== '&&' && operator !== '||') return null
      const test = operator === '&&' ? left : t.unaryExpression('!', left)
      statements = [t.ifStatement(test, t.blockStatement(statements))]
      at = parent
      continue
    }
    if (parent.isExpressionStatement() && Array.isArray(parent.container))
      return { host: parent, statements }
    return null
  }
}

/**
 * Writes each island program of `programs` (each `{ call }`, the program call node the island
 * decode placed in `ast`) in place of its call, in place. Returns `{ inlined, kept }`, how many
 * programs were written in place and how many stay as calls.
 */
export function inlineIslandPrograms(ast, programs) {
  const calls = new Set(programs.map((p) => p.call))
  let inlined = 0
  if (calls.size)
    traverse(ast, {
      CallExpression(path) {
        if (!calls.has(path.node)) return
        const body = programBody(path.node)
        const place = body && placed(path, body)
        if (!place) return
        calls.delete(path.node)
        place.host.replaceWithMultiple(place.statements)
        inlined++
      },
    })
  return { inlined, kept: programs.length - inlined }
}
