import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { isWrittenPath } from './host-names/writes.js'
import { WriteOrder, oneWrite, writingStatement } from './string-names.js'
import { outerFunctions } from './string-tables.js'
import { dynamicScope } from './host-names/host-names.js'

// Around the whole decode: the program reads some of its own functions as text (`f.toString()`,
// `f + ""`), and every stage that rewrites a function changes that text. Before the first stage,
// each function of the input is recorded with its source text, the slice of the input a fresh
// engine's `Function.prototype.toString` returns for it. After the last stage, each read of a
// name's function as text is written as the recorded text where the name holds that function when
// the read runs: its one write is the recorded function and is proved to run before the read (the
// string-name fold's order proof), or the name is the function's declaration. Each text is written
// once, as a `var` declared by the outer function's first statement, and the reads read that name.
// A function a stage made has no record, and its reads keep the name.

/**
 * The source text of each function of `ast`, parsed from `source` and not yet changed: a WeakMap
 * from the function node to its slice of `source`.
 */
export function recordFunctionSources(ast, source) {
  const texts = new WeakMap()
  traverse(ast, {
    Function(path) {
      const { start, end } = path.node
      texts.set(path.node, source.slice(start, end))
    },
  })
  return texts
}

// The read of `path`'s value as text, or null: `{ at, whole }`, `at` the node the text replaces.
// `x.toString()` with no arguments is replaced whole; in `x + "s"` or `"s" + x`, `x` is, or the
// whole sum when `"s"` is empty.
function textRead(path) {
  const parent = path.parentPath
  if (
    parent.isMemberExpression({ object: path.node }) &&
    (parent.node.computed
      ? t.isStringLiteral(parent.node.property, { value: 'toString' })
      : t.isIdentifier(parent.node.property, { name: 'toString' })) &&
    parent.parentPath.isCallExpression({ callee: parent.node }) &&
    parent.parent.arguments.length === 0
  )
    return { at: parent.parentPath }
  if (parent.isBinaryExpression({ operator: '+' })) {
    const other = path.key === 'left' ? parent.node.right : parent.node.left
    if (t.isStringLiteral(other))
      return { at: other.value === '' ? parent : path }
  }
  return null
}

// Whether some reference of `binding` is the object of a member written, updated or deleted, so
// the function may carry its own `toString` or `valueOf`.
function memberWritten(binding) {
  return binding.referencePaths.some((ref) => {
    const member = ref.parentPath
    if (!member.isMemberExpression({ object: ref.node })) return false
    const user = member.parentPath
    return (
      isWrittenPath(member) ||
      user.isUnaryExpression({ operator: 'delete', argument: member.node })
    )
  })
}

// Whether a write of `binding` gives it a function: its declaration, or a write whose value is
// one.
function holdsAFunction(binding) {
  if (binding.path.isFunctionDeclaration()) return true
  const values = [
    binding.path.isVariableDeclarator() ? binding.path.node.init : null,
    ...binding.constantViolations.map((w) =>
      w.isAssignmentExpression() ? w.node.right : null,
    ),
  ]
  return values.some((value) => t.isFunction(value))
}

// The recorded text `binding` holds at the read `at`, or null.
function textAt(binding, at, texts, order) {
  if (memberWritten(binding)) return null
  // A declaration is made before any code of its scope runs, so every read sees it.
  if (binding.path.isFunctionDeclaration())
    return binding.constantViolations.length
      ? null
      : (texts.get(binding.path.node) ?? null)
  const write = oneWrite(binding)
  const value = write?.node[write.isVariableDeclarator() ? 'init' : 'right']
  if (!texts.has(value)) return null
  const statement = writingStatement(write, binding)
  if (!statement || !order.before(binding, { statement, write }, at))
    return null
  return texts.get(value)
}

// Restores the text reads in `outer`; returns `{ restored, kept }`. A parameter's default or
// pattern runs before the body's first statement, so an outer function with one restores nothing.
function restoreIn(outer, texts, captures) {
  const order = new WriteOrder(outer, captures)
  const plain = outer.node.params.every((param) => t.isIdentifier(param))
  const restores = []
  let kept = 0
  outer.traverse({
    Identifier(path) {
      if (!path.isReferencedIdentifier()) return
      const read = textRead(path)
      const binding = read && path.scope.getBinding(path.node.name)
      if (!binding || !holdsAFunction(binding)) return
      const text = plain ? textAt(binding, path, texts, order) : null
      if (text === null) kept++
      else restores.push({ at: read.at, text, binding })
    },
  })
  // One name per text, named after the first name read as it, unique in the program.
  const names = new Map()
  for (const { at, text, binding } of restores) {
    if (!names.has(text))
      names.set(
        text,
        outer.scope.generateUid(`${binding.identifier.name}_source`),
      )
    at.replaceWith(t.identifier(names.get(text)))
  }
  if (names.size)
    outer.get('body').unshiftContainer(
      'body',
      t.variableDeclaration(
        'var',
        [...names].map(([text, name]) =>
          t.variableDeclarator(t.identifier(name), t.stringLiteral(text)),
        ),
      ),
    )
  return { restored: restores.length, kept }
}

/**
 * Writes, in place, each read of a name's function as text in every outer function of `ast` with
 * a block body and no `with` or direct `eval`, as the function's text in `texts`
 * (`recordFunctionSources`): `x.toString()` and `x + "s"` / `"s" + x`, where `x` holds a recorded
 * function when the read runs and no member of it is ever written. Each text is declared once, by
 * a `var` the outer function's first statement, and the reads read its name. `captures` are the built-in
 * capture recovery's (`recoverBuiltinCaptures`), for the order proof. Returns the census: the reads
 * restored and the reads of a name given a function kept.
 */
export function restoreFunctionSources(ast, texts, captures = []) {
  const census = { restored: 0, kept: 0 }
  let program = null
  for (const outer of outerFunctions(ast)) {
    program = outer.scope.getProgramParent()
    if (!t.isBlockStatement(outer.node.body) || dynamicScope(outer.node))
      continue
    for (const [key, value] of Object.entries(
      restoreIn(outer, texts, captures),
    ))
      census[key] += value
  }
  // The reads replaced mention the names no more, and the texts' names are new: the bindings and
  // references as a fresh parse gives them.
  if (census.restored) program.crawl()
  return census
}
