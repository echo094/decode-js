import * as t from '@babel/types'
import { isBoundCall } from './wrappers.js'

// The forms in which the outer function calls or binds one of its functions `F`, read through the
// built-ins the capture recovery named: a direct call `F(a…)`, and a bind through the captured
// `call` and `bind` `n(X, t, B, F, u, a…)`. `F` may be written `(0, F)`. A call through the bound
// `call`, `n(F, null, a…)`, is a direct call by then (`foldBoundCalls`).

export class CallForms {
  /**
   * `captures` are the built-in capture recovery's `{ id, meaning }`: the variables it made, by
   * their declarator's identifier.
   */
  constructor(captures) {
    this.captures = new Map(captures.map(({ id, meaning }) => [id, meaning]))
  }

  // Whether `node` names a recovered capture of `kind` and `name` that nothing writes again.
  captured(node, scope, kind, name) {
    if (!t.isIdentifier(node)) return false
    const binding = scope.getBinding(node.name)
    const meaning = binding && this.captures.get(binding.identifier)
    return (
      meaning?.kind === kind &&
      meaning.name === name &&
      binding.constantViolations.length === 0
    )
  }

  // `call` bound to itself: the prelude's or a recovered capture.
  boundCall(node, scope) {
    return (
      isBoundCall(node, scope) ||
      this.captured(node, scope, 'bound', 'Function.prototype.call')
    )
  }

  /**
   * The form the mention `path` of a function is in, or null: `{ kind, call, value, first }`, its
   * kind (`direct` or `bind`), the call path, the node standing for the function (the
   * mention, or `(0, F)` around it) and the index of the call's argument the function receives
   * first.
   */
  formOf(path) {
    let value = path
    const sequence = path.parentPath
    if (
      sequence.isSequenceExpression() &&
      sequence.node.expressions.at(-1) === path.node &&
      sequence.node.expressions.slice(0, -1).every((e) => t.isLiteral(e))
    )
      value = sequence
    const call = value.parentPath
    if (!call.isCallExpression()) return null
    const form = (kind, first) => ({ kind, call, value: value.node, first })
    if (call.node.callee === value.node) return form('direct', 0)
    const [first, , third, fourth] = call.node.arguments
    const scope = call.scope
    if (
      fourth === path.node &&
      this.boundCall(call.node.callee, scope) &&
      this.boundCall(first, scope) &&
      this.captured(third, scope, 'builtin', 'Function.prototype.bind')
    )
      return form('bind', 5)
    return null
  }
}
