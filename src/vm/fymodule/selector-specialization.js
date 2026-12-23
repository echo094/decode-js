import * as t from '@babel/types'
import { declaresLexically, hostOccurrences } from './host-names/host-names.js'
import { childNodes, nodesUnder } from './syntax/walks.js'
import { BINARY } from './syntax/operators.js'

// A merged function specialized for one selector value: a copy in which the selector is that
// constant, each test of it folded, each branch a folded test rules out dropped, and every own
// declaration nothing in the copy uses any longer removed.

/** The tests a selector may stand in. */
export const SELECTOR_TESTS = new Set(['===', '!==', '==', '!='])

/**
 * Whether the function node `fn` is one a merged function's split wrote (its mark,
 * `extra.fymoduleSplit`).
 */
export const isSplitFunction = (fn) => !!fn.extra?.fymoduleSplit

/**
 * `fn` (a merged function node read as `merged`) specialized for the selector `value`: a copy named
 * `name` without the selector parameter, each selector test folded, each branch a folded test
 * rules out dropped, the selector's write and declarator removed, the unlabeled block that declared
 * it merged into its list when it declares nothing else lexically, and every own `var` declarator
 * and nested function declaration nothing in it uses any longer removed. The copy is marked
 * (`isSplitFunction`).
 */
export function specialize(fn, merged, value, name) {
  const original = nodesUnder(fn)
  const copy = t.cloneNode(fn, true)
  const copied = nodesUnder(copy)
  const at = (node) => copied[original.indexOf(node)]
  const constant = value - merged.offset
  const folding = new Folding({
    tests: new Map(
      merged.tests.map((test) => {
        const left = t.isNumericLiteral(test.left) ? test.left.value : constant
        const right = t.isNumericLiteral(test.right)
          ? test.right.value
          : constant
        return [at(test), BINARY[test.operator](left, right)]
      }),
    ),
    write: at(merged.write),
    declarator: at(merged.declarator),
    block: merged.block && at(merged.block),
  })
  folding.fold(copy)
  copy.params.splice(merged.index, 1)
  copy.id = t.identifier(name)
  copy.extra = { ...copy.extra, fymoduleSplit: true }
  pruneUnused(copy)
  return copy
}

// One specialization's rewrite of the copied tree, bottom up: the selector tests to their values,
// the decided branches, the selector's write and declarator gone. A node's result is the node, a
// replacement, null (removed) or `{ spread: block }` (a kept branch whose statements may join the
// list around it).
class Folding {
  constructor({ tests, write, declarator, block }) {
    this.tests = tests
    this.write = write
    this.declarator = declarator
    this.block = block
  }

  fold(node) {
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const child = node[key]
      if (Array.isArray(child))
        node[key] = child.flatMap((item) => this.listItem(item))
      else if (child && typeof child.type === 'string') {
        const result = this.fold(child)
        node[key] =
          result?.spread ??
          result ??
          (key === 'alternate' ? null : t.blockStatement([]))
      }
    }
    return this.simplify(node)
  }

  // An item of a list, as the items that replace it.
  listItem(item) {
    if (!item) return [item]
    if (item === this.write) return []
    const result = this.fold(item)
    if (result === null) return []
    if (result.spread)
      return declaresLexically(result.spread.body)
        ? [result.spread]
        : result.spread.body
    // The block that declared the selector, in a statement list, holds nothing of its own.
    if (result === this.block && !declaresLexically(result.body))
      return result.body
    return [result]
  }

  simplify(node) {
    if (this.tests.has(node)) return t.booleanLiteral(this.tests.get(node))
    if (t.isVariableDeclaration(node)) {
      node.declarations = node.declarations.filter((d) => d !== this.declarator)
      return node.declarations.length ? node : null
    }
    if (
      t.isUnaryExpression(node, { operator: '!' }) &&
      t.isBooleanLiteral(node.argument)
    )
      return t.booleanLiteral(!node.argument.value)
    if (t.isIfStatement(node) && t.isBooleanLiteral(node.test)) {
      const kept = node.test.value ? node.consequent : node.alternate
      if (!kept) return null
      return t.isBlockStatement(kept) ? { spread: kept } : kept
    }
    if (t.isConditionalExpression(node) && t.isBooleanLiteral(node.test))
      return node.test.value ? node.consequent : node.alternate
    return node
  }
}

// Removes the function's own `var` declarators without initializer and its nested function
// declarations that nothing in it reads or writes, until none is left.
function pruneUnused(fn) {
  for (;;) {
    const owned = new Map()
    const visit = (node, list) => {
      if (t.isFunction(node) && node !== fn) {
        if (list && t.isFunctionDeclaration(node)) owned.set(node.id, { node })
        return
      }
      if (list && t.isVariableDeclaration(node, { kind: 'var' }))
        for (const d of node.declarations)
          if (t.isIdentifier(d.id) && !d.init) owned.set(d.id, { node, d })
      // Only a statement of a list can go whole.
      const listed = new Set(Object.values(node).filter(Array.isArray).flat())
      for (const child of childNodes(node))
        visit(child, listed.has(child) && t.isStatement(child))
    }
    visit(fn.body, true)
    const names = new Set([...owned.keys()].map((id) => id.name))
    const used = new Set()
    for (const { node } of hostOccurrences(fn, names))
      if (!owned.has(node)) used.add(node.name)
    const unused = [...owned].filter(([id]) => !used.has(id.name))
    if (!unused.length) return
    const drop = new Set(unused.map(([, { node, d }]) => d ?? node))
    const strip = (node) => {
      for (const key of t.VISITOR_KEYS[node.type] ?? []) {
        const value = node[key]
        if (Array.isArray(value)) {
          node[key] = value.filter((item) => !drop.has(item))
          node[key].forEach((item) => item && strip(item))
        } else if (value && typeof value.type === 'string') strip(value)
      }
      if (t.isVariableDeclaration(node))
        node.declarations = node.declarations.filter((d) => !drop.has(d))
    }
    strip(fn.body)
    // A declaration left with no declarator goes.
    const empty = (node) => {
      for (const key of t.VISITOR_KEYS[node.type] ?? []) {
        const value = node[key]
        if (Array.isArray(value)) {
          node[key] = value.filter(
            (item) =>
              !(t.isVariableDeclaration(item) && !item.declarations.length),
          )
          node[key].forEach((item) => item && empty(item))
        } else if (value && typeof value.type === 'string') empty(value)
      }
    }
    empty(fn.body)
  }
}
