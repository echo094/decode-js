import traverse from '@babel/traverse'

// A function expression's name is known only inside it, so a minifier may give it the name of a variable
// around it. Written as a declaration, the function would take that variable's place.

/** Gives each such function that is called in place, and so becomes a declaration, a name of its own. */
export function separateNames(ast) {
  traverse(ast, {
    FunctionExpression(path) {
      const { id } = path.node
      if (!id || path.key !== 'callee') return
      const around = path.parentPath.scope
      if (!around.hasBinding(id.name, true)) return
      const name = around.generateUid(id.name)
      // A parameter of the same name hides the function's, which is then not read inside.
      if (path.scope.getOwnBinding(id.name)?.kind === 'local')
        path.scope.rename(id.name, name)
      path.node.id.name = name
    },
  })
  traverse.cache.clear()
}
