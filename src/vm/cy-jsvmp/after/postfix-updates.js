import * as t from '@babel/types'
import _traverse from '@babel/traverse'
import { evaluatedFirst, FIRST_FIELD } from './evaluated-first.js'
import { filterDeclarations } from './variables.js'

const traverse = _traverse.default ?? _traverse

// The encoder rewrites `x++` before it compiles: as a statement to `x; ++x`, and as a value to
// `t = x, ++x, t`. In the backend's program that is `x = x + 1`, with a copy to t before it and one
// read of t after it.

// How often each variable is mentioned and in how many functions.
function countMentions(tree) {
  const mentions = new Map()
  const visit = (node, fn) => {
    if (t.isVariableDeclaration(node)) return
    if (t.isIdentifier(node)) {
      const found = mentions.get(node.name) ?? {
        count: 0,
        functions: new Set(),
      }
      found.count += 1
      found.functions.add(fn)
      mentions.set(node.name, found)
    }
    const inside = t.isFunction(node) ? node : fn
    for (const key of t.VISITOR_KEYS[node.type])
      for (const child of [node[key]].flat()) if (child) visit(child, inside)
  }
  visit(tree.program, null)
  return mentions
}

// A place that calls nothing to find its object and key.
const isPlain = (node) =>
  (t.isMemberExpression(node) &&
    isPlain(node.object) &&
    isPlain(node.property)) ||
  t.isIdentifier(node) ||
  t.isThisExpression(node) ||
  t.isStringLiteral(node) ||
  t.isNumericLiteral(node)

// `X = X + 1` or `X = X - 1`: `{ target, operator }`, else null.
function stepOf(node) {
  if (!t.isAssignmentExpression(node, { operator: '=' })) return null
  const { left, right } = node
  if (
    !t.isBinaryExpression(right) ||
    !['+', '-'].includes(right.operator) ||
    !t.isNumericLiteral(right.right, { value: 1 }) ||
    !t.isNodesEquivalent(left, right.left)
  )
    return null
  return { target: left, operator: right.operator.repeat(2) }
}

class Updates {
  constructor({ tree, variables }, { variables: updated, members }) {
    this.variables = variables
    this.updated = updated
    this.members = members
    this.mentions = countMentions(tree)
  }

  // The step at `node` when the bytecode says it is an update. `functionId` is the function's.
  updateOf(node, functionId) {
    const step = stepOf(node)
    if (!step) return null
    const { target } = step
    if (t.isMemberExpression(target)) {
      const { object, property } = target
      const known = this.members.has(functionId)
      return known && isPlain(object) && isPlain(property) ? step : null
    }
    const own = this.variables.get(target.name)
    return own && this.updated(own) ? step : null
  }

  // Whether `name` is written here and read once at most.
  isTemporary(name) {
    return this.variables.has(name) && this.mentions.get(name).count <= 2
  }

  // The mentions of `node` in `next`.
  targetIn(next, node) {
    const nodes = new Set()
    t.traverseFast(next, (child) => {
      if (t.isNodesEquivalent(child, node)) nodes.add(child)
    })
    const own = t.isIdentifier(node) && this.mentions.get(node.name)
    return { private: Boolean(own) && own.functions.size === 1, nodes }
  }

  // Rewrites a run of expressions evaluated one after another. `expressions` holds the nodes, `null`
  // where a statement starts with none. `unused` tells the ones whose value nothing uses: only those
  // are the parts of an update, while any may read its value. Returns the indexes left out.
  rewrite(expressions, unused, functionId) {
    const dropped = new Set()
    for (let index = 0; index < expressions.length; index++) {
      const node = expressions[index]
      const step =
        node && unused(index) ? this.updateOf(node, functionId) : null
      if (!step) continue
      const update = t.updateExpression(step.operator, step.target, false)
      expressions[index] = update
      const before = expressions[index - 1]
      if (!before || !unused(index - 1)) continue
      if (t.isNodesEquivalent(before, step.target)) dropped.add(index - 1)
      if (
        !t.isAssignmentExpression(before, { operator: '=' }) ||
        !t.isIdentifier(before.left) ||
        !t.isNodesEquivalent(before.right, step.target)
      )
        continue
      dropped.add(index - 1)
      this.placeValue(expressions, index, before.left.name, update)
    }
    return dropped
  }

  // `t = x; x++`: the update goes where t is read when that is the next thing evaluated, else to t.
  placeValue(expressions, index, name, update) {
    const { count } = this.mentions.get(name)
    if (count === 1 && this.variables.has(name)) return
    const next = expressions[index + 1]
    if (
      next &&
      this.isTemporary(name) &&
      evaluatedFirst(next, name, this.targetIn(next, update.argument))
    ) {
      expressions[index + 1] = replaceRead(next, name, update)
      expressions[index] = null
    } else
      expressions[index] = t.assignmentExpression(
        '=',
        t.identifier(name),
        update,
      )
  }
}

function replaceRead(node, name, update) {
  if (t.isIdentifier(node, { name })) return update
  for (const key of t.VISITOR_KEYS[node.type]) {
    const child = node[key]
    if (Array.isArray(child))
      node[key] = child.map((each) => each && replaceRead(each, name, update))
    else if (child) node[key] = replaceRead(child, name, update)
  }
  return node
}

function rewriteStatements(updates, statements, functionId) {
  const fields = statements.map((statement) => FIRST_FIELD[statement.type])
  const expressions = statements.map((statement, i) =>
    fields[i] ? statement[fields[i]] : null,
  )
  const unused = (index) => t.isExpressionStatement(statements[index])
  const dropped = updates.rewrite(expressions, unused, functionId)
  return statements.filter((statement, i) => {
    if (dropped.has(i)) return false
    if (!fields[i] || !statement[fields[i]]) return true
    if (!expressions[i]) return false
    statement[fields[i]] = expressions[i]
    return true
  })
}

const functionIdOf = (path) =>
  path.getFunctionParent()?.node.extra?.vmFunction?.functionId

/**
 * Writes the postfix updates of the source again. `updated` is lower-program's record: only a variable
 * or property the bytecode updates is touched, as `x = x + 1` means something else for a string.
 * Variables that are no longer used lose their declaration.
 */
export function restorePostfixUpdates(program, names, updated) {
  const { tree } = program
  const updates = new Updates(program, {
    variables: ({ functionId, register }) =>
      updated.variables
        .get(functionId)
        .has(names.get(functionId).get(register)),
    members: updated.members,
  })
  traverse(tree, {
    'BlockStatement|SwitchCase'(path) {
      const field = path.isSwitchCase() ? 'consequent' : 'body'
      const { node } = path
      node[field] = rewriteStatements(updates, node[field], functionIdOf(path))
    },
    SequenceExpression: {
      exit(path) {
        const { expressions } = path.node
        const unused = (index) => index < expressions.length - 1
        const id = functionIdOf(path)
        const dropped = updates.rewrite(expressions, unused, id)
        const left = expressions.filter((each, i) => each && !dropped.has(i))
        if (left.length === 1) path.replaceWith(left[0])
        else path.node.expressions = left
      },
    },
  })
  filterDeclarations(tree, countMentions(tree))
}
