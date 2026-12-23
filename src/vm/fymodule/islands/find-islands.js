import * as t from '@babel/types'
import { declaresName } from '../host-names/host-names.js'
import { childNodes, contains } from '../syntax/walks.js'

// `declaresName` walks the function's body; one answer per function and name is kept for a run.
function declarations() {
  const known = new WeakMap()
  return (fn, name) => {
    if (!known.has(fn)) known.set(fn, new Map())
    const names = known.get(fn)
    if (!names.has(name)) names.set(name, declaresName(fn, name))
    return names.get(name)
  }
}

// The bytecode islands of a fymodule source, found by what each interpreter cannot run without:
// its instruction fetch, one array read at `4 * p`, `4 * p + 1`, `4 * p + 2` and `4 * p + 3`.
// Reading only: nothing is changed, nothing runs.

// A product of `4` and another operand, either way round.
const scaledByFour = (node) =>
  t.isBinaryExpression(node, { operator: '*' }) &&
  (t.isNumericLiteral(node.left, { value: 4 }) ||
    t.isNumericLiteral(node.right, { value: 4 }))

const simpleAssignment = (node) =>
  t.isAssignmentExpression(node, { operator: '=' }) && t.isIdentifier(node.left)

// The unconditional assignments a statement makes where it stands, in evaluation order: the
// statement's expression or its top-level sequence items, and the assignments nested in their
// member indexes. A conditional, logical or function part is not entered.
function unconditionalAssignments(statement) {
  const found = []
  const visit = (node) => {
    if (!node || t.isFunction(node)) return
    if (
      t.isConditionalExpression(node) ||
      t.isLogicalExpression(node) ||
      t.isStatement(node)
    )
      return
    if (t.isSequenceExpression(node)) return node.expressions.forEach(visit)
    if (t.isAssignmentExpression(node)) {
      visit(node.right)
      if (simpleAssignment(node)) found.push(node)
      else visit(node.left)
      return
    }
    if (t.isMemberExpression(node)) {
      visit(node.object)
      if (node.computed) visit(node.property)
      return
    }
    for (const child of childNodes(node)) visit(child)
  }
  if (t.isExpressionStatement(statement)) visit(statement.expression)
  if (!t.isVariableDeclaration(statement)) return found
  for (const d of statement.declarations.filter((d) => d.init)) {
    visit(d.init)
    // A declarator with an initializer assigns where it stands.
    if (t.isIdentifier(d.id))
      found.push({ left: d.id, right: d.init, start: d.start, end: d.end })
  }
  return found
}

// The value a name holds at a read: the latest unconditional assignment to it before the read
// within the read's statement list, or null.
function latestAssignment(name, before) {
  for (let k = before.length - 1; k >= 0; k--)
    if (before[k].left.name === name) return before[k]
  return null
}

// `{ base, offset }` of an index: `base + n` and names set so resolve through their assignments.
function resolveIndex(node, before, depth = 0) {
  if (simpleAssignment(node)) return resolveIndex(node.right, before, depth)
  if (t.isIdentifier(node) && depth < 8) {
    const set = latestAssignment(node.name, before)
    if (set) {
      const index = before.indexOf(set)
      return resolveIndex(set.right, before.slice(0, index), depth + 1)
    }
  }
  if (
    t.isBinaryExpression(node, { operator: '+' }) &&
    t.isNumericLiteral(node.right)
  ) {
    const inner = resolveIndex(node.left, before, depth)
    return { base: inner.base, offset: inner.offset + node.right.value }
  }
  return { base: node, offset: 0 }
}

// The statement lists of a function: its body and every block or case list below it, outside
// nested functions.
const LIST_KEYS = Object.freeze({
  BlockStatement: 'body',
  SwitchCase: 'consequent',
  Program: 'body',
})

// Every computed read `a[e]` of an identifier `a` in `statement` itself (not in a statement list
// nested in it, not in a nested function), each with the assignments that have run before it: the
// list's earlier ones, the statement's own that end before the read, and those in its index.
function computedReads(statement, earlier, own) {
  const reads = []
  const visit = (node) => {
    if (!node || t.isFunction(node) || Object.hasOwn(LIST_KEYS, node.type))
      return
    if (
      t.isMemberExpression(node) &&
      node.computed &&
      t.isIdentifier(node.object)
    ) {
      const before = own.filter(
        (a) =>
          a.end <= node.start ||
          (a.start >= node.property.start && a.end <= node.property.end),
      )
      reads.push({ node, before: [...earlier, ...before] })
    }
    for (const child of childNodes(node)) visit(child)
  }
  if (Object.hasOwn(LIST_KEYS, statement.type)) return reads
  visit(statement)
  return reads
}

// The arrays `fn` fetches from: a read of one array name, declared outside `fn`, at offsets 0 to
// 3 of one base `4 * p`.
function fetchesOf(fn, declares) {
  const groups = new Map()
  const visitList = (statements) => {
    let earlier = []
    for (const statement of statements) {
      if (Object.hasOwn(LIST_KEYS, statement.type)) {
        visitList(statement[LIST_KEYS[statement.type]])
        continue
      }
      const own = unconditionalAssignments(statement)
      for (const { node, before } of computedReads(statement, earlier, own)) {
        if (declares(fn, node.object.name)) continue
        const { base, offset } = resolveIndex(node.property, before)
        if (!scaledByFour(base)) continue
        const key = `${node.object.name}\u0000${JSON.stringify(t.cloneNode(base, true, true))}`
        if (!groups.has(key))
          groups.set(key, { array: node.object.name, offsets: new Set() })
        groups.get(key).offsets.add(offset)
      }
      earlier = [...earlier, ...own]
      nestedLists(statement)
    }
  }
  // Every statement list inside `node`, each read afresh, outside nested functions.
  const nestedLists = (node) => {
    if (t.isFunction(node)) return
    for (const child of childNodes(node))
      if (Object.hasOwn(LIST_KEYS, child.type))
        visitList(child[LIST_KEYS[child.type]])
      else nestedLists(child)
  }
  visitList(fn.body.body)
  return [...groups.values()]
    .filter(({ offsets }) => [0, 1, 2, 3].every((k) => offsets.has(k)))
    .map(({ array }) => array)
}

// The fill of `name` in `owner`'s statement list: `var name = tmp` right after a statement whose
// expression, or its sequence's last item, is `(tmp = []).push(…words)`. Null when absent.
function fillOf(owner, name) {
  const body = t.isProgram(owner) ? owner.body : owner.body.body
  for (let k = 1; k < body.length; k++) {
    const statement = body[k]
    if (!t.isVariableDeclaration(statement)) continue
    const declarator = statement.declarations.find(
      (d) => t.isIdentifier(d.id, { name }) && t.isIdentifier(d.init),
    )
    if (!declarator) continue
    const previous = body[k - 1]
    if (!t.isExpressionStatement(previous)) return null
    const expression = t.isSequenceExpression(previous.expression)
      ? previous.expression.expressions.at(-1)
      : previous.expression
    const callee = t.isCallExpression(expression) && expression.callee
    if (
      t.isMemberExpression(callee) &&
      !callee.computed &&
      t.isIdentifier(callee.property, { name: 'push' }) &&
      t.isAssignmentExpression(callee.object, { operator: '=' }) &&
      t.isIdentifier(callee.object.left, { name: declarator.init.name }) &&
      t.isArrayExpression(callee.object.right) &&
      callee.object.right.elements.length === 0
    )
      return {
        statement: previous,
        call: expression,
        words: expression.arguments,
      }
    return null
  }
  return null
}

/**
 * The islands of `ast`, as `{ islands, refusals }`. Each island is
 * `{ interpreter, functions, bytecode, owner, fill, hostCase, line }`: the function holding the
 * fetch, the program and the functions around it down to the interpreter (outermost first), the
 * name of the array it fetches from, the function or program declaring that name, the fill
 * (`{ statement, call, words }`) and the nearest switch case around the owner (or null).
 * A fetch whose array has no fill, or an array two functions fetch from, is a refusal
 * `{ code, line }` and no island.
 */
export function findIslands(ast) {
  const program = ast.program ?? ast
  const declares = declarations()
  const fetches = []
  const walk = (node, functions, cases) => {
    if (!node || typeof node.type !== 'string') return
    const inner = t.isFunction(node) ? [...functions, node] : functions
    if (t.isFunction(node) && t.isBlockStatement(node.body))
      for (const array of fetchesOf(node, declares)) {
        const owner =
          [...functions].reverse().find((fn) => declares(fn, array)) ?? program
        fetches.push({
          interpreter: node,
          bytecode: array,
          owner,
          cases,
          functions: inner,
        })
      }
    const below = t.isSwitchCase(node) ? [...cases, node] : cases
    for (const child of childNodes(node)) walk(child, inner, below)
  }
  walk(program, [program], [])
  const islands = []
  const refusals = []
  const line = (node) => node.loc?.start.line ?? null
  for (const fetch of fetches) {
    const sharing = fetches.filter(
      (other) =>
        other.owner === fetch.owner && other.bytecode === fetch.bytecode,
    )
    if (sharing.length > 1) {
      refusals.push({
        code: 'island-shared-bytecode',
        line: line(fetch.interpreter),
      })
      continue
    }
    const fill = fillOf(fetch.owner, fetch.bytecode)
    if (!fill) {
      refusals.push({ code: 'island-no-fill', line: line(fetch.interpreter) })
      continue
    }
    // The owner's own case: the nearest case around the owner, not inside it.
    const hostCase =
      [...fetch.cases].reverse().find((c) => !contains(fetch.owner, c)) ?? null
    islands.push({
      interpreter: fetch.interpreter,
      functions: fetch.functions,
      bytecode: fetch.bytecode,
      owner: fetch.owner,
      fill,
      hostCase,
      line: line(fetch.interpreter),
    })
  }
  return { islands, refusals }
}
