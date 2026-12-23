import * as t from '@babel/types'

// An expression whose value is discarded, written as the statements that run it: a sequence's
// items in turn, `a && X` as `if (a) X`, `a || X` as `if (!a) X`, `c ? X : Y` as
// `if (c) X else Y`. The value is discarded either way, so each form runs the same code in the
// same order; the statements show the branch the operator hides.

const INVERSE = { '===': '!==', '!==': '===', '==': '!=', '!=': '==' }

// The test of an `if` that runs where `test` is falsy: `!x`'s own operand (an `if` reads only its
// test's truth), an equality's inverse, else `!test`.
function negated(test) {
  if (t.isUnaryExpression(test, { operator: '!' })) return test.argument
  if (t.isBinaryExpression(test) && INVERSE[test.operator])
    return t.binaryExpression(INVERSE[test.operator], test.left, test.right)
  return t.unaryExpression('!', test)
}

// An arm's statements as an `if`'s branch: the one statement, else a block; an `if` alone is
// braced too, so no `else` reads as belonging to the other `if`.
const branchBody = (statements) =>
  statements.length === 1 && !t.isIfStatement(statements[0])
    ? statements[0]
    : t.blockStatement(statements)

// `if (test) consequent else alternate` of two statement lists, an empty one left out; with both
// empty, the test alone.
function ifOf(test, consequent, alternate) {
  if (!consequent.length && !alternate.length)
    return [t.expressionStatement(test)]
  if (!consequent.length)
    return [t.ifStatement(negated(test), branchBody(alternate))]
  return [
    t.ifStatement(
      test,
      branchBody(consequent),
      alternate.length ? branchBody(alternate) : null,
    ),
  ]
}

// A literal (not a template, which runs its expressions), or `void` of one: it runs nothing.
const literal = (node) => t.isLiteral(node) && !t.isTemplateLiteral(node)
const runsNothing = (node) =>
  literal(node) ||
  (t.isUnaryExpression(node, { operator: 'void' }) && literal(node.argument))

// `expression`'s statements, each item of a sequence and each arm of a branch written by `part`.
function written(expression, part) {
  if (t.isSequenceExpression(expression))
    return expression.expressions.flatMap(part)
  if (t.isLogicalExpression(expression) && expression.operator !== '??') {
    const { operator, left, right } = expression
    return ifOf(operator === '&&' ? left : negated(left), part(right), [])
  }
  if (t.isConditionalExpression(expression))
    return ifOf(
      expression.test,
      part(expression.consequent),
      part(expression.alternate),
    )
  return runsNothing(expression) ? [] : [t.expressionStatement(expression)]
}

/**
 * The statements that run `expression`, whose value is discarded: sequences, `&&`, `||` and `?:`
 * written as statements and `if`s at every level, each arm of more than one statement a block; a
 * literal, or `void` of one, is no statement. The nodes are `expression`'s own, not copies.
 */
function asStatements(expression) {
  return written(expression, asStatements)
}

// Whether `statement` is a branch written as an operator: a whole `&&`, `||` or `?:`.
const packedBranch = (statement) =>
  t.isExpressionStatement(statement) &&
  (t.isLogicalExpression(statement.expression, { operator: '&&' }) ||
    t.isLogicalExpression(statement.expression, { operator: '||' }) ||
    t.isConditionalExpression(statement.expression))

// Writes the packed branches inside the statement `node`, in place: each statement list and each
// lone branch or body it holds, never entering a function or an expression.
function writeInside(node) {
  if (t.isFunction(node)) return
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const value = node[key]
    if (Array.isArray(value)) {
      if (value.every((item) => t.isStatement(item)))
        node[key] = writeBranchStatements(value)
    } else if (t.isStatement(value)) {
      if (packedBranch(value))
        node[key] = branchBody(asStatements(value.expression))
      else writeInside(value)
    } else if (t.isCatchClause(value)) writeInside(value)
  }
  // A switch's cases are no statements; each holds a statement list.
  if (t.isSwitchStatement(node)) node.cases.forEach(writeInside)
}

/**
 * The statement list `statements` with each branch packed into an operator (a whole `&&`, `||`
 * or `?:` statement) written as the statements that run it (`asStatements`), at every depth of
 * its statements, never inside a function or an expression; a plain sequence statement stays.
 * The lists inside are rewritten in place.
 */
export function writeBranchStatements(statements) {
  return statements.flatMap((statement) => {
    if (packedBranch(statement)) return asStatements(statement.expression)
    writeInside(statement)
    return [statement]
  })
}

/**
 * The statements of `expression`'s outer form alone, its items and arms each one expression
 * statement as written: `(a, b)` as `a; b;`, `c && X` as `if (c) X;`.
 */
export function outerStatements(expression) {
  return written(expression, (part) =>
    runsNothing(part) ? [] : [t.expressionStatement(part)],
  )
}
