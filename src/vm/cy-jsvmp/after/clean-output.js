import * as t from '@babel/types'
import _traverse from '@babel/traverse'
import uncomputeMember from '../../../visitor/atomic/uncompute-member.js'
import uncomputePropertyKey from '../../../visitor/atomic/uncompute-property-key.js'
import { Mentions } from './mentions.js'
import { nameValues } from './name-values.js'
import { nameOf } from './restore-names.js'
import { foldSingleUses } from './single-use.js'

const traverse = _traverse.default ?? _traverse

// `catch (e) { x = e; ... }` is `catch (x) { ... }` when only this catch uses `x`. Returns the
// catches written so; `gone` takes the declarations of their variables.
function nameCatches(tree, mentions, gone) {
  const named = new Set()
  t.traverseFast(tree, (clause) => {
    if (!t.isCatchClause(clause) || !clause.param) return
    const { param, body } = clause
    const { left, right } = body.body[0]?.expression ?? {}
    const variable = left && mentions.bindingOf(left)
    const thrown = mentions.bindingOf(param)
    if (
      variable?.kind !== 'let' ||
      mentions.bindingOf(right) !== thrown ||
      mentions.uses(thrown).length !== 1
    )
      return
    const inside = new Set()
    t.traverseFast(body, (node) => {
      inside.add(node)
    })
    if (!mentions.uses(variable).every(({ node }) => inside.has(node))) return
    clause.param = left
    body.body.shift()
    gone.add(variable.identifier)
    named.add(clause)
  })
  return named
}

function dropDeclarations(tree, gone) {
  t.traverseFast(tree, (node) => {
    if (!t.isFunction(node)) return
    const { body } = node.body
    const [head] = body
    if (!t.isVariableDeclaration(head)) return
    head.declarations = head.declarations.filter(({ id }) => !gone.has(id))
    if (!head.declarations.length) body.shift()
  })
}

const isBareReturn = (node) =>
  t.isReturnStatement(node) &&
  (!node.argument ||
    (t.isUnaryExpression(node.argument, { operator: 'void' }) &&
      t.isLiteral(node.argument.argument)))

// Drops the `return` that ends `list`, whose end is the function's end. A finalizer's is no such
// return: it stops an exception.
function dropFinalReturn(list) {
  const last = list.at(-1)
  if (isBareReturn(last)) list.pop()
  else if (t.isTryStatement(last)) {
    dropFinalReturn(last.block.body)
    if (last.handler) dropFinalReturn(last.handler.body.body)
  } else if (t.isIfStatement(last))
    for (const arm of [last.consequent, last.alternate])
      if (t.isBlockStatement(arm) && arm.body.length > 1)
        dropFinalReturn(arm.body)
}

// Names a script cannot declare with `let`: the global object's own that cannot be redefined.
const FIXED_GLOBALS = new Set([
  'undefined',
  'NaN',
  'Infinity',
  'window',
  'document',
  'location',
  'top',
])

// Whether the function's statements mean the same at the top level of a script.
function standsAlone(statements) {
  let alone = true
  const visit = (node) => {
    if (t.isReturnStatement(node)) alone = false
    if (t.isIdentifier(node, { name: 'arguments' })) alone = false
    if (t.isVariableDeclarator(node) && FIXED_GLOBALS.has(node.id.name))
      alone = false
    if (t.isFunction(node)) return
    for (const key of t.VISITOR_KEYS[node.type])
      for (const child of [node[key]].flat()) if (child) visit(child)
  }
  statements.forEach(visit)
  return alone
}

// The backend writes the program as a function called once, inside another called once. Its statements
// go to the top level, or into the outer function where they need one.
function unwrap({ tree, root }) {
  const shell = tree.program.body[0].expression.callee.body
  const helpers = shell.body.slice(0, shell.body.indexOf(root))
  const statements = [...helpers, ...root.body.body]
  if (!helpers.length && standsAlone(statements)) tree.program.body = statements
  else shell.body = statements
}

/**
 * Removes what the backend's own form leaves in the program: values and caught errors in variables of
 * their own, a `return` that ends a function, computed names of plain properties and the functions
 * around the program. What still has no name gets one. `names` is lower-program's record.
 */
export function cleanOutput(program, names) {
  const { tree, variables } = program
  const unnamed = new Set(
    [...variables]
      .filter(([, variable]) => nameOf(variable, names) === null)
      .map(([name]) => name),
  )
  const mentions = new Mentions(tree)
  const gone = foldSingleUses(tree, unnamed, mentions)
  const named = nameCatches(tree, mentions, gone)
  for (const clause of named)
    if (unnamed.has(clause.param.name)) named.delete(clause)
  dropDeclarations(tree, gone)
  t.traverseFast(tree, (node) => {
    if (t.isFunction(node)) dropFinalReturn(node.body.body)
  })
  traverse(tree, uncomputeMember)
  traverse(tree, uncomputePropertyKey)
  unwrap(program)
  nameValues(tree, unnamed, named)
}
