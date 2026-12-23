import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { declines } from '../decline.js'
import { dispatcherRoles } from './dispatcher/dispatcher.js'
import { markMachineryCapture } from './machinery-captures/machinery-captures.js'

// A case body `call(function () { ... }, this)`, where `call` is `Function.prototype.call` bound
// to itself: the call runs the function with the host's `this`, so its statements run in place.
// Each wrapper is inlined, innermost first; its own bindings move to the host under fresh names.

const { decline, accepted, refused } = declines('fymodule-wrapper')

const isCallOfCall = (node, scope) =>
  t.isMemberExpression(node) &&
  !node.computed &&
  t.isIdentifier(node.property, { name: 'call' }) &&
  t.isMemberExpression(node.object) &&
  !node.object.computed &&
  t.isIdentifier(node.object.property, { name: 'prototype' }) &&
  t.isIdentifier(node.object.object, { name: 'Function' }) &&
  !scope.getBinding('Function')

// Whether every write of `binding` is its own declarator, whose initializer `accepts`.
function onlyInitializedBy(binding, accepts) {
  const declarator = binding?.path
  if (!declarator?.isVariableDeclarator() || !accepts(declarator.node.init))
    return false
  return binding.constantViolations.every(
    (path) => path.node === declarator.node,
  )
}

// `X.bind(X)` where X is `Function.prototype.call`: calling it with `(f, self)` is `f.call(self)`.
export function isBoundCall(callee, scope) {
  if (!t.isIdentifier(callee)) return false
  const binding = scope.getBinding(callee.name)
  // The bound name is read where the callee is declared, not where it is called.
  return onlyInitializedBy(binding, (init) => {
    if (
      !t.isCallExpression(init) ||
      init.arguments.length !== 1 ||
      !t.isMemberExpression(init.callee) ||
      init.callee.computed ||
      !t.isIdentifier(init.callee.property, { name: 'bind' }) ||
      !t.isIdentifier(init.callee.object) ||
      !t.isIdentifier(init.arguments[0], { name: init.callee.object.name })
    )
      return false
    const target = binding.scope.getBinding(init.callee.object.name)
    return onlyInitializedBy(target, (value) =>
      isCallOfCall(value, target.scope),
    )
  })
}

// The wrapped function of a statement `call(function () {...}, this)`, or null.
function wrappedFunction(path) {
  const call = path.node.expression
  if (!t.isCallExpression(call) || call.arguments.length !== 2) return null
  const [fn, self] = call.arguments
  if (
    !t.isFunctionExpression(fn) ||
    !t.isThisExpression(self) ||
    !isBoundCall(call.callee, path.scope)
  )
    return null
  return path.get('expression.arguments.0')
}

// The host function a wrapper's statements run in once every wrapper around it is inlined.
function realHost(path) {
  let fn = path.getFunctionParent()
  while (fn && isWrapped(fn)) fn = fn.parentPath.getFunctionParent()
  return fn
}

// Whether a function is the one a wrapper statement runs in place.
function isWrapped(fn) {
  const statement = fn.parentPath?.parentPath
  return (
    fn.parentPath.isCallExpression() &&
    statement.isExpressionStatement() &&
    wrappedFunction(statement)?.node === fn.node
  )
}

// What the wrapper's own body uses, outside nested functions.
function bodyUses(fn) {
  const uses = {
    this: false,
    arguments: false,
    return: false,
    declaration: false,
  }
  fn.traverse({
    Function(inner) {
      if (inner.isFunctionDeclaration()) uses.declaration = true
      inner.skip()
    },
    ThisExpression() {
      uses.this = true
    },
    ReturnStatement() {
      uses.return = true
    },
    MetaProperty() {
      uses.arguments = true
    },
    Identifier(id) {
      if (id.node.name === 'arguments' && id.isReferencedIdentifier())
        uses.arguments = true
    },
  })
  return uses
}

function checkWrapper(fn, roles) {
  const node = fn.node
  if (node.params.length || node.id || node.async || node.generator)
    decline(
      'wrapper-signature',
      'The wrapped function takes parameters or names itself',
    )
  const uses = bodyUses(fn)
  if (uses.return) decline('wrapper-return', 'The wrapped function returns')
  if (uses.arguments)
    decline('wrapper-arguments', 'The wrapped function reads its own arguments')
  if (uses.declaration)
    decline(
      'wrapper-function-declaration',
      'The wrapped function declares a function',
    )
  if (uses.this && realHost(fn)?.isArrowFunctionExpression())
    decline(
      'wrapper-arrow-this',
      "The wrapper's `this` is not its arrow host's",
    )
  for (const binding of Object.values(fn.scope.bindings)) {
    if (binding.kind !== 'var')
      decline('wrapper-binding', `${binding.identifier.name} is not a var`)
    // Each call starts its bindings undefined; inlined, they keep their last value. Only a
    // binding written before any read, or never used, is the same either way.
    const role = roles.get(binding.path.node)
    const unused =
      binding.referencePaths.length === 0 &&
      binding.constantViolations.length === 0
    if (!(role === 'state' || role === 'header' || (role === 'bare' && unused)))
      decline(
        'wrapper-binding',
        `${binding.identifier.name} may be read before the wrapper writes it`,
      )
  }
}

// The labels around `path` up to its real host, wrappers included.
function enclosingLabels(path) {
  const labels = new Set()
  for (let up = path.parentPath; up; up = up.parentPath) {
    if (up.isLabeledStatement()) labels.add(up.node.label.name)
    if (up.isFunction() && !isWrapped(up)) break
  }
  return labels
}

// Renames the wrapper's labels that an enclosing label of the same name would shadow.
function renameLabels(fn, outer) {
  fn.traverse({
    Function(inner) {
      inner.skip()
    },
    LabeledStatement(labeled) {
      const name = labeled.node.label.name
      if (!outer.has(name)) return
      const fresh = fn.scope.generateUid(name)
      labeled.node.label = t.identifier(fresh)
      labeled.get('body').traverse({
        Function(inner) {
          inner.skip()
        },
        'BreakStatement|ContinueStatement'(jump) {
          if (jump.node.label?.name === name)
            jump.node.label = t.identifier(fresh)
        },
      })
    },
  })
}

// Marks the declarators of a wrapper's bound `call` and of the `Function.prototype.call` it binds.
function markBoundCall(callee, scope) {
  const bound = scope.getBinding(callee.name).path
  const target = bound.scope.getBinding(bound.node.init.callee.object.name).path
  for (const { node } of [bound, target]) markMachineryCapture(node)
}

function inlineWrapper(statement, roles) {
  const fn = wrappedFunction(statement)
  checkWrapper(fn, roles)
  markBoundCall(statement.node.expression.callee, statement.scope)
  renameLabels(fn, enclosingLabels(statement))
  const host = realHost(fn)?.scope ?? statement.scope.getProgramParent()
  for (const name of Object.keys(fn.scope.bindings))
    fn.scope.rename(name, host.generateUid(name))
  statement.replaceWithMultiple(fn.node.body.body)
}

/** The wrapper statements of `ast`, innermost first. */
export function wrapperStatements(ast) {
  const statements = []
  traverse(ast, {
    ExpressionStatement: {
      exit(path) {
        if (wrappedFunction(path)) statements.push(path)
      },
    },
  })
  return statements
}

/**
 * Inlines every wrapper of `ast`, innermost first, and marks the bound `call` each called through
 * (`isMachineryCapture`). Returns the census `{ inlined, refusals }`,
 * refusals as `{ code, message, line }`.
 */
export function inlineWrappers(ast) {
  const roles = dispatcherRoles(ast)
  const statements = wrapperStatements(ast)
  let inlined = 0
  const refusals = []
  for (const statement of statements) {
    const line = statement.node.loc?.start.line ?? null
    const record = (() => {
      try {
        return accepted(inlineWrapper(statement, roles))
      } catch (error) {
        return refused(error)
      }
    })()
    if (record.ok) inlined++
    else refusals.push({ ...record.diagnostic, line })
  }
  return { inlined, refusals }
}
