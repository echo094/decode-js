import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { evaluateConstant } from './constant-value.js'
import { hostOccurrences } from '../host-names/host-names.js'

// A flattened loop, read by its dispatcher: `for (init; void 0 !== S;) { var header; switch (d)
// { ... } }`. The state S is a variable or an array slot `a[N]`; the header's variables and the
// discriminant are arithmetic over S, so each state value selects one case and one set of header
// values, which the dispatcher's own decode computes here: by what the loop runs, not by how it is
// written.

export const { decline } = declines('fymodule-frontend')

const isVoid0 = (node) =>
  t.isUnaryExpression(node, { operator: 'void' }) &&
  t.isNumericLiteral(node.argument, { value: 0 })

const isSlot = (node) =>
  t.isMemberExpression(node) &&
  node.computed &&
  t.isIdentifier(node.object) &&
  t.isNumericLiteral(node.property)

// The state node a loop's test reads against undefined, or null.
function loopState(node) {
  if (!t.isForStatement(node) || node.update) return null
  const test = node.test
  if (!t.isBinaryExpression(test, { operator: '!==' }) || !isVoid0(test.left))
    return null
  return t.isIdentifier(test.right) || isSlot(test.right) ? test.right : null
}

// The loop's header and switch, when its body is exactly those two statements.
function loopParts(node) {
  const body = t.isBlockStatement(node.body) ? node.body.body : []
  if (
    body.length !== 2 ||
    !t.isVariableDeclaration(body[0], { kind: 'var' }) ||
    !t.isSwitchStatement(body[1])
  )
    return null
  return { header: body[0], dispatch: body[1] }
}

/** Whether `node` is a flattened loop's dispatcher. */
export function isDispatcherLoop(node) {
  return loopState(node) !== null && loopParts(node) !== null
}

/**
 * The role of each declarator the dispatcher loops of `ast` own, by declarator node: `state` (the
 * loop's own `var S = N`), `header` (an initialized header variable), `bare` (a header declarator
 * with no initializer).
 */
export function dispatcherRoles(ast) {
  const roles = new Map()
  t.traverseFast(ast, (node) => {
    if (!isDispatcherLoop(node)) return
    if (t.isVariableDeclaration(node.init))
      for (const declarator of node.init.declarations)
        roles.set(declarator, 'state')
    for (const declarator of loopParts(node).header.declarations)
      roles.set(declarator, declarator.init ? 'header' : 'bare')
  })
  return roles
}

// The occurrences of the state in `root`, each with its parent and key: for a variable the host's
// binding of its name, for a slot `a[N]` the member expressions on the host's `a` with that key.
export function stateOccurrences(root, state) {
  if (t.isIdentifier(state)) return hostOccurrences(root, new Set([state.name]))
  return hostOccurrences(root, new Set([state.object.name]))
    .filter(
      ({ parent, key }) =>
        key === 'object' &&
        t.isMemberExpression(parent) &&
        t.isNodesEquivalent(parent, state),
    )
    .map((found) => ({
      ...found,
      node: found.parent,
      parent: found.outer.parent,
      key: found.outer.key,
    }))
}

/** The init's expressions before the state's own write, and the node of the state's initial value. */
export function readInit(node, state) {
  const init = node.init
  if (t.isVariableDeclaration(init, { kind: 'var' })) {
    const [declarator, ...rest] = init.declarations
    if (
      rest.length ||
      !t.isIdentifier(state) ||
      !t.isIdentifier(declarator.id, { name: state.name }) ||
      !declarator.init
    )
      decline('loop-init', 'The init declares more than the state')
    return { prefix: [], value: declarator.init }
  }
  const expressions = t.isSequenceExpression(init)
    ? [...init.expressions]
    : [init].filter(Boolean)
  const last = expressions.pop()
  if (
    !t.isAssignmentExpression(last, { operator: '=' }) ||
    !t.isNodesEquivalent(last.left, state)
  )
    decline('loop-init', 'The init does not end by writing the state')
  return { prefix: expressions, value: last.right }
}

/** The dispatcher of a flattened loop node, or a refusal. */
export function readDispatcher(node) {
  const state = loopState(node)
  const parts = state && loopParts(node)
  if (!parts)
    decline('not-a-dispatcher', 'The loop is not a flattened dispatcher')
  const { prefix, value } = readInit(node, state)
  const initial = evaluateConstant(value)
  if (!initial) decline('loop-init', 'The initial state is not a constant')
  return {
    loop: node,
    state,
    prefix,
    initial: initial.value,
    header: parts.header.declarations.filter((d) => d.init),
    bare: parts.header.declarations.filter((d) => !d.init),
    dispatch: parts.dispatch,
  }
}

/**
 * What the dispatcher computes for state value `value`: the header variables' values (a Map by
 * name) and the index of the case the switch enters (-1 when none).
 */
export function decodeState(dispatcher, value) {
  const header = new Map()
  const known = { state: dispatcher.state, value, names: header }
  for (const declarator of dispatcher.header) {
    if (!t.isIdentifier(declarator.id))
      decline('header-not-constant', 'A header declarator is a pattern')
    const result = evaluateConstant(declarator.init, known)
    if (!result)
      decline(
        'header-not-constant',
        `Header ${declarator.id.name} is not arithmetic over the state`,
      )
    header.set(declarator.id.name, result.value)
  }
  const discriminant = evaluateConstant(dispatcher.dispatch.discriminant, known)
  if (!discriminant)
    decline(
      'discriminant-not-constant',
      'The discriminant is not arithmetic over the state',
    )
  const cases = dispatcher.dispatch.cases
  let index = cases.findIndex((switchCase) => {
    if (!switchCase.test) return false
    const test = evaluateConstant(switchCase.test)
    if (!test)
      decline('case-test-not-constant', 'A case test is not a constant')
    return test.value === discriminant.value
  })
  if (index < 0) index = cases.findIndex((switchCase) => !switchCase.test)
  return { header, caseIndex: index }
}
