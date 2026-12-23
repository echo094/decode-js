import * as t from '@babel/types'
import { nodesUnder } from '../syntax/walks.js'

// Which occurrences of a name are the host function's own binding, read from the tree as it is
// now: an occurrence is the host's unless a scope between it and the host declares the name
// again. Nothing is cached across rewrites, so a read after a rewrite sees the rewritten tree.

function addBindingNames(node, names) {
  for (const name of Object.keys(t.getBindingIdentifiers(node))) names.add(name)
}

// The names a function declares in its own scope: its parameters, its own name when it is an
// expression, and every `var` and function declaration in its body outside nested functions.
function functionDeclares(node) {
  const names = new Set()
  for (const param of node.params)
    for (const name of Object.keys(t.getBindingIdentifiers(param)))
      names.add(name)
  if (t.isFunctionExpression(node) && node.id) names.add(node.id.name)
  if (!t.isBlockStatement(node.body)) return names
  t.traverseFast(node.body, (child) => {
    if (t.isFunction(child)) {
      if (t.isFunctionDeclaration(child) && child.id) names.add(child.id.name)
      return t.traverseFast.skip
    }
    if (t.isVariableDeclaration(child, { kind: 'var' }))
      addBindingNames(child, names)
  })
  return names
}

// The lexical names a statement list declares in its own block.
function blockDeclares(statements) {
  const names = new Set()
  for (const statement of statements) {
    if (t.isVariableDeclaration(statement) && statement.kind !== 'var')
      addBindingNames(statement, names)
    if (
      (t.isClassDeclaration(statement) || t.isFunctionDeclaration(statement)) &&
      statement.id
    )
      names.add(statement.id.name)
  }
  return names
}

/** Whether the statement list `statements` declares a name in its own block. */
export const declaresLexically = (statements) =>
  blockDeclares(statements).size > 0

/**
 * Whether the subtree holds a `with` or a direct `eval`, which could reach a name dynamically.
 */
export const dynamicScope = (node) =>
  nodesUnder(node).some(
    (child) =>
      t.isWithStatement(child) ||
      (t.isCallExpression(child) &&
        t.isIdentifier(child.callee, { name: 'eval' })),
  )

// The names a scope node declares, by node type; a node that opens no scope declares none.
const SCOPE_DECLARES = Object.freeze({
  FunctionDeclaration: functionDeclares,
  FunctionExpression: functionDeclares,
  ArrowFunctionExpression: functionDeclares,
  ObjectMethod: functionDeclares,
  ClassMethod: functionDeclares,
  ClassPrivateMethod: functionDeclares,
  CatchClause: (node) =>
    new Set(node.param ? Object.keys(t.getBindingIdentifiers(node.param)) : []),
  BlockStatement: (node) => blockDeclares(node.body),
  SwitchStatement: (node) =>
    blockDeclares(node.cases.flatMap((switchCase) => switchCase.consequent)),
  ForStatement: (node) =>
    t.isVariableDeclaration(node.init) && node.init.kind !== 'var'
      ? blockDeclares([node.init])
      : new Set(),
  ForInStatement: (node) =>
    t.isVariableDeclaration(node.left) && node.left.kind !== 'var'
      ? blockDeclares([node.left])
      : new Set(),
  ForOfStatement: (node) =>
    t.isVariableDeclaration(node.left) && node.left.kind !== 'var'
      ? blockDeclares([node.left])
      : new Set(),
})

export function declaresName(node, name) {
  return (
    Object.hasOwn(SCOPE_DECLARES, node.type) &&
    SCOPE_DECLARES[node.type](node).has(name)
  )
}

// Whether an identifier in `parent` at `key` names a binding (read or written), not a property
// key, a label or a meta property.
function namesBinding(parent, key) {
  if (!parent) return true
  if (
    (t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) &&
    key === 'property'
  )
    return parent.computed
  if (
    (t.isObjectProperty(parent) ||
      t.isObjectMethod(parent) ||
      t.isClassMethod(parent) ||
      t.isClassProperty(parent)) &&
    key === 'key'
  )
    return parent.computed
  return !(
    t.isLabeledStatement(parent) ||
    t.isBreakStatement(parent) ||
    t.isContinueStatement(parent) ||
    t.isMetaProperty(parent)
  )
}

// Whether `node` is the root's own scope: the root, or a function root's body block, whose lexical
// names are the function's.
const isRootScope = (node, root) =>
  node === root || (t.isFunction(root) && node === root.body)

/**
 * Every occurrence of `names` in `root` that is the host's binding, as `{ node, parent, key,
 * index, outer, inFunction }`: `outer` is the parent's own `{ parent, key, index, outer }`, and so
 * on up to the root; `inFunction` is true when a function lies between it and `root`. A scope that
 * declares a name hides that name below it; `root` itself is not asked, nor, for a function, its
 * body block.
 */
export function hostOccurrences(root, names) {
  const found = []
  const visit = (node, at, hidden, inFunction) => {
    const { parent, key, index } = at
    if (t.isIdentifier(node)) {
      if (
        names.has(node.name) &&
        !hidden.has(node.name) &&
        namesBinding(parent, key)
      )
        found.push({ node, parent, key, index, outer: at.outer, inFunction })
      return
    }
    const here = (childKey, childIndex) => ({
      parent: node,
      key: childKey,
      index: childIndex,
      outer: at,
    })
    let below = hidden
    if (!isRootScope(node, root) && Object.hasOwn(SCOPE_DECLARES, node.type)) {
      const declared = SCOPE_DECLARES[node.type](node)
      const newly = [...names].filter(
        (name) => declared.has(name) && !hidden.has(name),
      )
      if (newly.length) below = new Set([...hidden, ...newly])
    }
    // A function declaration's own name belongs to the scope around it.
    if (t.isFunctionDeclaration(node) && node.id && node !== root)
      visit(node.id, here('id', null), hidden, inFunction)
    const nested = inFunction || (node !== root && t.isFunction(node))
    for (const childKey of t.VISITOR_KEYS[node.type] ?? []) {
      if (t.isFunctionDeclaration(node) && childKey === 'id') continue
      const value = node[childKey]
      if (Array.isArray(value))
        value.forEach(
          (item, itemIndex) =>
            item && visit(item, here(childKey, itemIndex), below, nested),
        )
      else if (value && typeof value.type === 'string')
        visit(value, here(childKey, null), below, nested)
    }
  }
  visit(
    root,
    { parent: null, key: null, index: null, outer: null },
    new Set(),
    false,
  )
  return found
}
