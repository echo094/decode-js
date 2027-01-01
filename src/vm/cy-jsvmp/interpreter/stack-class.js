import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'

// The class an interpreter keeps its stack in, and which of its methods is which of an array's.

const refuse = (message) => decline('unknown-operation', message)

function nodesOf(tree) {
  const nodes = []
  t.traverseFast(tree, (node) => {
    nodes.push(node)
  })
  return nodes
}

const ownField = (node) =>
  t.isMemberExpression(node, { computed: false }) &&
  t.isThisExpression(node.object)
    ? node.property.name
    : null

// The fields of `this` a method adds one to (`by` 1) or takes one from (`by` -1).
function stepped(nodes, by) {
  const [short, long] = by > 0 ? ['++', '+='] : ['--', '-=']
  return nodes
    .filter(
      (node) =>
        t.isUpdateExpression(node, { operator: short }) ||
        (t.isAssignmentExpression(node, { operator: long }) &&
          t.isNumericLiteral(node.right, { value: 1 })),
    )
    .map((node) => ownField(node.argument ?? node.left))
}

const stores = (nodes, name) =>
  nodes.some(
    (node) =>
      t.isAssignmentExpression(node) && t.isIdentifier(node.right, { name }),
  )

function roleOf({ params, nodes }, length) {
  if (params.length === 1 && stores(nodes, params[0].name)) return 'push'
  if (params.length > 0 || !stepped(nodes, -1).includes(length)) return null
  if (stepped(nodes, 1).includes(length)) return null
  return nodes.some((node) => t.isLoop(node)) ? 'shift' : 'pop'
}

// A method that takes one and adds one back, and calls nothing.
const isIdle = ({ params, nodes }, length) =>
  params.length === 0 &&
  [1, -1].every((by) => stepped(nodes, by).includes(length)) &&
  !nodes.some((node) => t.isCallExpression(node) || t.isLoop(node))

/**
 * `{ members, idle }`. `members` is the name an array gives to each member of the class: a Map from a member's name to `push`, `pop`,
 * `shift` or `length`, a member that is none of them left out. `idle` holds the methods that leave the
 * stack as it is.
 */
export function readStackClass(declaration) {
  const methods = new Map()
  for (const { expression } of declaration.body.body) {
    const name =
      t.isAssignmentExpression(expression) && ownField(expression.left)
    if (!name || !t.isFunctionExpression(expression.right)) continue
    const { params, body } = expression.right
    methods.set(name, { params, nodes: nodesOf(body) })
  }
  const taken = [...methods.values()].flatMap(({ nodes }) => stepped(nodes, -1))
  const [length, ...others] = new Set(taken)
  if (!length || others.length > 0) refuse('The stack class counts no length')
  const members = new Map([[length, 'length']])
  for (const [name, method] of methods) {
    const role = roleOf(method, length)
    if (role) members.set(name, role)
  }
  if (new Set(members.values()).size !== members.size)
    refuse('Two methods of the stack class do the same')
  const idle = [...methods].filter(([, method]) => isIdle(method, length))
  return { members, idle: new Set(idle.map(([name]) => name)) }
}
