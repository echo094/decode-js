import * as t from '@babel/types'
import { ownDeclarations } from '../syntax/walks.js'

// The host declarations of the emitted slot program, written back in the source's shape.

// Whether `statement` writes an anonymous function expression to one of `names`: `N = function
// (…) {…};`.
function closureWrite(statement, names) {
  const write = statement.expression
  return (
    t.isExpressionStatement(statement) &&
    t.isAssignmentExpression(write, { operator: '=' }) &&
    t.isIdentifier(write.left) &&
    names.includes(write.left.name) &&
    t.isFunctionExpression(write.right) &&
    !write.right.id
  )
}

// The names each `var` declarator of `fn`'s own code declares (nested functions apart), `except`
// one declaration apart.
const ownVarDeclared = (fn, except) =>
  new Set(
    ownDeclarations(fn.body)
      .filter((node) => node.kind === 'var' && node !== except)
      .flatMap((node) => Object.keys(t.getBindingIdentifiers(node))),
  )

// Writes the hoisted closures after a head back as declarations: the statements after `head` in
// `list` must be, until one write `N = function (…) {…};` of each of `names` is found, those
// writes and function declarations (the hoisted declarations naming no register, which run
// nothing). Returns the names written, or null when they are not so found.
function hoistedBack(list, head, names) {
  const found = new Map()
  for (let at = list.indexOf(head) + 1; found.size < names.length; at++) {
    const statement = list[at]
    if (t.isFunctionDeclaration(statement)) continue
    if (!statement || !closureWrite(statement, names)) return null
    const { name } = statement.expression.left
    if (found.has(name)) return null
    found.set(name, at)
  }
  for (const [name, at] of found) {
    const { params, body, generator, async, extra } = list[at].expression.right
    list[at] = t.functionDeclaration(
      t.identifier(name),
      params,
      body,
      generator,
      async,
    )
    // The declaration is the frame's function as the expression was (its `vmFunction` mark).
    if (extra) list[at].extra = extra
  }
  return new Set(found.keys())
}

/**
 * Writes each frame's host declarations back in the source's shape, under `root`, in place, from
 * the frame's head (the `var` block tagged `fymoduleHead` with its hoisted names) at the top level
 * of its function's body: each hoisted closure the backend wrote after the head, among the hoisted
 * declarations written as they stand, `N = function (…) {…};`, becomes `function N(…) {…}` where it stood (created before any other code of the
 * function runs, the closure is what the declaration would hold); then the head keeps only the
 * names no declaration of the function's own code declares besides it, and goes when it keeps
 * none, so each name is declared as often as the source declared it. A head whose writes are not
 * all so found keeps them and its names; one not at a function body's top level stays whole.
 * Returns `{ written, kept }`, the hoisted declarations written and kept.
 */
export function writeHostDeclarations(root) {
  const census = { written: 0, kept: 0 }
  // Each head, untagged, with its function (or null).
  const heads = []
  const owners = new Map()
  t.traverseFast(root, (node) => {
    if (t.isFunction(node) && t.isBlockStatement(node.body))
      owners.set(node.body.body, node)
  })
  t.traverseFast(root, (node) => {
    for (const key of t.VISITOR_KEYS[node.type] ?? [])
      for (const item of Array.isArray(node[key]) ? node[key] : [])
        if (item?.extra?.fymoduleHead) {
          const { fymoduleHead, ...rest } = item.extra
          item.extra = rest
          heads.push({
            head: item,
            names: fymoduleHead.hoisted,
            list: node[key],
            fn: owners.get(node[key]) ?? null,
          })
        }
  })
  for (const { head, names, list, fn } of heads) {
    if (!fn) {
      census.kept += names.length
      continue
    }
    const written = names.length ? hoistedBack(list, head, names) : new Set()
    if (!written) census.kept += names.length
    else census.written += names.length
    const declared = ownVarDeclared(fn, head)
    head.declarations = head.declarations.filter(
      ({ id }) => !written?.has(id.name) && !declared.has(id.name),
    )
    if (head.declarations.length === 0) list.splice(list.indexOf(head), 1)
  }
  return census
}
