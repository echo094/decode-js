import * as t from '@babel/types'

// A transfer that ends the statement it targets says what running off that statement's end does: a
// loop body's `continue`, a labeled block's `break`. It is not written, whichever statement it ends.

// The statements of an `if` arm.
const armStatements = (arm) => (t.isBlockStatement(arm) ? arm.body : [arm])

// The test of an `if` whose arms swap: `!c` written `c`, anything else `!(test)`.
const negatedTest = (test) =>
  t.isUnaryExpression(test, { operator: '!' })
    ? test.argument
    : t.unaryExpression('!', test)

/**
 * `statements` without the transfer that ends them, `tail`'s `{ type, label }` (a statement type and
 * the label it names, null for none): their last statement, or the last of each arm of a last `if`,
 * whose ends are theirs, again on what each drop leaves last (a transfer after an `if` whose arm
 * ends in one uncovers it). An arm left empty is not written: the other arm goes under the swapped
 * test, and with both empty the test stays unless it reads one of the function's own variables
 * (their names, `tail.variables`), as a conditional with two empty arms is written: a bare name that
 * is no variable is a global read, which may throw. Returns `statements` itself when nothing is
 * dropped.
 */
export function withoutTail(statements, tail) {
  const last = statements.at(-1)
  const before = statements.slice(0, -1)
  if (last?.type === tail.type && (last.label?.name ?? null) === tail.label)
    return withoutTail(before, tail)
  if (!t.isIfStatement(last)) return statements
  const consequent = armStatements(last.consequent)
  const alternate = last.alternate ? armStatements(last.alternate) : []
  const newConsequent = withoutTail(consequent, tail)
  const newAlternate = withoutTail(alternate, tail)
  if (newConsequent === consequent && newAlternate === alternate)
    return statements
  const block = (body) => (body.length ? t.blockStatement(body) : null)
  if (newConsequent.length)
    return [
      ...before,
      t.ifStatement(last.test, block(newConsequent), block(newAlternate)),
    ]
  if (newAlternate.length)
    return [
      ...before,
      t.ifStatement(negatedTest(last.test), block(newAlternate)),
    ]
  return t.isIdentifier(last.test) && tail.variables.has(last.test.name)
    ? before
    : [...before, t.expressionStatement(last.test)]
}

/**
 * A labeled block as statements: itself while a `break` names its label, else its body, in a block
 * only when it declares a lexical name.
 */
export function neededLabel(labeled) {
  const { body } = labeled.body
  let broken = false
  t.traverseFast(labeled.body, (node) => {
    if (t.isBreakStatement(node) && node.label?.name === labeled.label.name)
      broken = true
  })
  if (broken) return [labeled]
  const lexical = body.some(
    (node) =>
      (t.isVariableDeclaration(node) && node.kind !== 'var') ||
      t.isClassDeclaration(node) ||
      t.isFunctionDeclaration(node),
  )
  return lexical ? [labeled.body] : body
}
