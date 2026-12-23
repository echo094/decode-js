import traverse from '@babel/traverse'
import * as t from '@babel/types'

// After the island programs are written in place: every binding an island program declares (its
// registers' `let`s and parameters, its functions' names, the backend's catch parameters), written
// in place or kept as a call, leaves the backend's `__recovered_` namespace, which the backend
// reserves for its own names. A binding is selected by the program the island decode recorded, never
// by its name: the program's nodes, moved into the host or not, are the declarations it made. Its
// name drops the prefix; a name used anywhere in the file takes the first free `_2`, `_3` suffix.

const prefix = '__recovered_'

// Every identifier node under `root` that declares a binding: a declarator's, a function's name and
// parameters, a catch parameter, a class's name.
function declaringIdentifiers(root, out) {
  const add = (pattern) => {
    for (const ids of Object.values(t.getBindingIdentifiers(pattern, true)))
      for (const id of [ids].flat()) out.add(id)
  }
  t.traverseFast(root, (node) => {
    if (t.isVariableDeclarator(node)) add(node.id)
    else if (t.isFunction(node)) {
      if (node.id) add(node.id)
      node.params.forEach(add)
    } else if (t.isCatchClause(node) && node.param) add(node.param)
    else if (t.isClass(node) && node.id) add(node.id)
  })
}

/**
 * Renames, in place, each binding of `ast` that a program of `programs` (each `{ call }`, the
 * program call node the island decode placed, since written in place or not) declares and whose
 * name is in the backend's namespace. Returns `{ renamed }`, how many bindings were renamed.
 */
export function renameIslandBindings(ast, programs) {
  const declaring = new Set()
  for (const { call } of programs) declaringIdentifiers(call, declaring)
  let renamed = 0
  if (!declaring.size) return { renamed }
  const taken = new Set()
  t.traverseFast(ast, (node) => {
    if (t.isIdentifier(node)) taken.add(node.name)
  })
  const bindings = new Set()
  traverse.cache.clear()
  traverse(ast, {
    Scopable(path) {
      for (const binding of Object.values(path.scope.bindings))
        if (declaring.has(binding.identifier)) bindings.add(binding)
    },
  })
  for (const binding of bindings) {
    const { name } = binding.identifier
    if (!name.startsWith(prefix)) continue
    const base = name.slice(prefix.length)
    let fresh = base
    for (let index = 2; taken.has(fresh) || !t.isValidIdentifier(fresh); )
      fresh = `${base}_${index++}`
    taken.add(fresh)
    binding.scope.rename(name, fresh)
    renamed++
  }
  traverse.cache.clear()
  return { renamed }
}
