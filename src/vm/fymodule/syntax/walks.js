import * as t from '@babel/types'

// The searches the frontend makes over a subtree as it is now, by Babel's own fast walk. A walk that
// rewrites the tree, or carries what it passed on its way down, is its stage's own.

const { skip, stop } = t.traverseFast

/** The child nodes of `node`, in tree order. */
export function childNodes(node) {
  const children = []
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const value = node[key]
    for (const child of Array.isArray(value) ? value : [value])
      if (child && typeof child.type === 'string') children.push(child)
  }
  return children
}

/** `node` and every node under it, in pre-order. */
export function nodesUnder(node) {
  const nodes = []
  t.traverseFast(node, (child) => {
    nodes.push(child)
  })
  return nodes
}

/** `node` and the nodes under it but those inside a function, whose own node is listed. */
export function ownNodes(node) {
  const nodes = []
  t.traverseFast(node, (child) => {
    nodes.push(child)
    return t.isFunction(child) ? skip : undefined
  })
  return nodes
}

/**
 * `node` and the nodes under it that share its `this` and `arguments`: those inside an arrow
 * function too, not those inside any other.
 */
export function contextNodes(node) {
  const nodes = []
  t.traverseFast(node, (child) => {
    nodes.push(child)
    return t.isFunction(child) && !t.isArrowFunctionExpression(child)
      ? skip
      : undefined
  })
  return nodes
}

/** Whether `target` is `node` or lies under it. */
export const contains = (node, target) =>
  t.traverseFast(node, (child) => (child === target ? stop : undefined))

/** The name of every identifier under `node`, whatever it names. */
export function identifierNames(node) {
  const names = new Set()
  t.traverseFast(node, (child) => {
    if (t.isIdentifier(child)) names.add(child.name)
  })
  return names
}

/** The variable declarations under `node` outside every function, in tree order. */
export const ownDeclarations = (node) =>
  ownNodes(node).filter((child) => t.isVariableDeclaration(child))
