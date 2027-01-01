import * as t from '@babel/types'
import _traverse from '@babel/traverse'

const traverse = _traverse.default ?? _traverse

const isWritten = ({ key, parent }) =>
  t.isUpdateExpression(parent) ||
  (key === 'left' &&
    (t.isAssignmentExpression(parent) || t.isForInStatement(parent)))

/**
 * Every identifier of the program that names a variable, by the variable's binding: `bindingOf`
 * gives the binding of an identifier, none for a global, and `of` the mentions of a binding,
 * `{ node, fn, written }`, its declaration among them.
 */
export class Mentions {
  constructor(tree) {
    this.bindings = new Map()
    this.byBinding = new Map()
    // Earlier stages changed the tree: its scopes are read again.
    traverse.cache.clear()
    traverse(tree, { Identifier: (path) => this.add(path) })
  }

  add(path) {
    if (!path.isReferencedIdentifier() && !path.isBindingIdentifier()) return
    const { node } = path
    const binding = path.scope.getBinding(node.name)
    if (!binding) return
    this.bindings.set(node, binding)
    if (!this.byBinding.has(binding)) this.byBinding.set(binding, [])
    this.byBinding.get(binding).push({
      node,
      fn: path.getFunctionParent()?.node ?? null,
      written: isWritten(path),
    })
  }

  bindingOf(node) {
    return this.bindings.get(node)
  }

  of(binding) {
    return this.byBinding.get(binding) ?? []
  }

  // Forgets a mention that is no longer in the program.
  drop(node) {
    const binding = this.bindingOf(node)
    const others = this.of(binding).filter((each) => each.node !== node)
    this.byBinding.set(binding, others)
  }

  // The mentions of a declared variable but its declaration.
  uses(binding) {
    return this.of(binding).filter(({ node }) => node !== binding.identifier)
  }

  // Whether a function other than `fn` writes the variable.
  writtenOutside(binding, fn) {
    return this.of(binding).some((each) => each.written && each.fn !== fn)
  }
}
