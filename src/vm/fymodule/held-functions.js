// The functions the program makes and holds by a name written once: read by the bound-call fold,
// the string folds and the unread stage, each of which needs to know what a name it calls or binds
// holds.

/**
 * The binding the function `fn` is held by, written once: its declaration's name, or the name a
 * declarator or an assignment writes it to; or null.
 */
export function holderOf(fn) {
  let id = null
  if (fn.isFunctionDeclaration()) id = fn.get('id')
  else if (fn.parentPath.isVariableDeclarator() && fn.key === 'init')
    id = fn.parentPath.get('id')
  else if (
    fn.parentPath.isAssignmentExpression({ operator: '=' }) &&
    fn.key === 'right'
  )
    id = fn.parentPath.get('left')
  if (!id?.isIdentifier()) return null
  const binding = id.scope.getBinding(id.node.name)
  if (!binding) return null
  const writes =
    binding.constantViolations.length +
    (binding.path.isVariableDeclarator() && binding.path.node.init ? 1 : 0) +
    (binding.path.isFunctionDeclaration() ? 1 : 0)
  return writes === 1 ? binding : null
}

/**
 * The function `binding` holds, when its one write is a function the program makes: a declaration,
 * or a declarator or assignment writing a function expression; or a function expression's own
 * name, read inside it, which always holds that function. The function's path, or null.
 */
export function heldFunction(binding) {
  const { path } = binding
  if (binding.kind === 'local' && path.isFunctionExpression()) return path
  let fn = null
  if (path.isFunctionDeclaration()) fn = path
  else if (path.isVariableDeclarator() && path.node.init) fn = path.get('init')
  else if (binding.constantViolations.length === 1)
    fn = binding.constantViolations[0].get('right')
  return fn?.isFunction() && holderOf(fn) === binding ? fn : null
}
