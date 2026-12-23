import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { CallForms } from './call-forms.js'
import { heldFunction } from './held-functions.js'

// After the built-in captures, before the merged functions' split: each call through the bound
// `call`, `n(F, null, a…)`, written as the direct call `F(a…)` where the two run the same
// function with the same `this`. `n` is `Function.prototype.call` bound to itself, so `n(F, null, a…)` is
// `F.call(null, a…)`; a direct call `F(a…)` gives `F` the `this` `undefined`. A sloppy function
// takes either as the global object; a strict one sees what it is given, which matters only if
// it reads `this`. `F` must be a function the program makes: a function expression in place, or a
// name written once that holds one, so that every call reads that function.

/** Whether `node` is `null`, `undefined` (the global) or `void` of a literal, as a `this`. */
function absentThis(node, scope) {
  if (t.isNullLiteral(node)) return true
  if (t.isIdentifier(node, { name: 'undefined' }))
    return !scope.getBinding('undefined')
  return (
    t.isUnaryExpression(node, { operator: 'void' }) &&
    t.isLiteral(node.argument)
  )
}

/**
 * Whether the function `fn` (a path) runs in strict mode: its own or an enclosing directive, or a
 * class.
 */
function strict(fn) {
  for (let p = fn; p; p = p.parentPath) {
    if (p.isClass()) return true
    if (!p.isProgram() && !p.isFunction()) continue
    // An arrow function's expression body has none.
    const { directives = [] } = p.isProgram() ? p.node : p.node.body
    if (directives.some((d) => d.value.value === 'use strict')) return true
  }
  return false
}

/** Whether the function `fn` (a path) reads `this`: in its body or an arrow function's in it. */
function readsThis(fn) {
  let found = false
  fn.traverse({
    ThisExpression(path) {
      found = true
      path.stop()
    },
    Function(path) {
      if (!path.isArrowFunctionExpression()) path.skip()
    },
  })
  return found
}

/**
 * The function the callee `target` (a path) is known to be: itself, a function expression in
 * place, or the one a name written once holds. The function's path, or null.
 */
function calledFunction(target) {
  if (target.isFunction()) return target
  const binding =
    target.isIdentifier() && target.scope.getBinding(target.node.name)
  return binding ? heldFunction(binding) : null
}

/**
 * Writes, in place, each call of `ast` through the bound `call` (the prelude's, or the capture
 * `captures` names) of a function the program makes, its `this` absent, as a direct call, where
 * the function is sloppy or reads no `this`. Returns the census `{ folded, kept }`: the calls
 * written and the calls through the bound `call` left (a callee not proved a function, a
 * `this` given, a strict function reading it, and the binds).
 */
export function foldBoundCalls(ast, captures = []) {
  const forms = new CallForms(captures)
  const census = { folded: 0, kept: 0 }
  traverse.cache.clear()
  traverse(ast, {
    CallExpression(path) {
      const { callee, arguments: args } = path.node
      if (!forms.boundCall(callee, path.scope)) return
      const [target, self] = args
      const fn = target && calledFunction(path.get('arguments.0'))
      if (
        !fn ||
        !self ||
        !absentThis(self, path.scope) ||
        (strict(fn) && readsThis(fn))
      ) {
        census.kept++
        return
      }
      path.node.callee = target
      path.node.arguments = args.slice(2)
      census.folded++
    },
    Program: {
      exit(path) {
        path.scope.crawl()
      },
    },
  })
  return census
}
