import * as t from '@babel/types'
import { heldFunction } from './held-functions.js'
import { inert } from './islands/fold-addons.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'

/**
 * Whether the value at `path` runs nothing when evaluated: the registers' inert values, `!` of a
 * literal, a variable of a function (`isFunctionVariable`, initialized wherever it is read), an
 * array literal of such values, a bind through the captured `call` and `bind` of a function the
 * program makes (`forms`' `bind`), its other operands inert, and an element read of a recipe array
 * the recipes stage proved (`proved.reads`).
 */
export function quiet(path, forms, proved) {
  if (inert(path)) return true
  if (path.isUnaryExpression({ operator: '!' }))
    return t.isLiteral(path.node.argument) && inert(path.get('argument'))
  if (path.isIdentifier())
    return isFunctionVariable(path.scope.getBinding(path.node.name))
  if (proved?.reads?.has(path.node)) return true
  if (path.isArrayExpression())
    return path.get('elements').every((e) => !e.node || quiet(e, forms, proved))
  return boundQuietly(path, forms)
}

// A bind `n(X, t, B, F, u, a…)` through the captured `call` and `bind`: `bind` reads `F`'s own
// `length` and `name`, which a function the program makes (held by a name written once) has as
// data, and runs none of it.
function boundQuietly(path, forms) {
  if (!path.isCallExpression()) return false
  const target = path.node.arguments[3]
  if (!t.isIdentifier(target)) return false
  const binding = path.scope.getBinding(target.name)
  if (!binding || !heldFunction(binding)) return false
  const mention = binding.referencePaths.find((p) => p.node === target)
  if (forms.formOf(mention)?.kind !== 'bind') return false
  return path.get('arguments').every((a, i) => i === 3 || inert(a))
}
