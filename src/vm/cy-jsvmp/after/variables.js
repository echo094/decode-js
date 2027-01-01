import * as t from '@babel/types'

// The variables of the program the backend wrote, by its own record of them (`variables`: name to
// `{ functionId, register, web }`), never by how their names look.

// The backend declares a function's variables in one statement at the head of its body. Declares each
// once, only those among `used` when it is given, and leaves no empty statement.
export function filterDeclarations(tree, used = null) {
  t.traverseFast(tree, (node) => {
    if (!t.isFunction(node)) return
    const parameters = new Set(node.params.map(({ name }) => name))
    const { body } = node.body
    const [head] = body
    if (!t.isVariableDeclaration(head)) return
    const seen = new Set(parameters)
    head.declarations = head.declarations.filter(({ id: { name } }) => {
      const first = !seen.has(name)
      seen.add(name)
      return first && (!used || used.has(name))
    })
    if (!head.declarations.length) body.shift()
  })
}

/** Renames variables, `renames` a Map from old name to new, and declares each once. */
export function renameVariables(tree, renames) {
  t.traverseFast(tree, (node) => {
    if (t.isIdentifier(node) && renames.has(node.name))
      node.name = renames.get(node.name)
  })
  filterDeclarations(tree)
}

/**
 * Makes each variable of the source one variable again. The backend writes a register as one variable
 * for every group of writes and reads that belong together; its foldings keep to the register, so the
 * groups can share one name.
 */
export function joinVariables({ tree, variables }, names) {
  const first = new Map()
  const renames = new Map()
  for (const [name, { functionId, register }] of variables) {
    if (!names.get(functionId).has(register)) continue
    const key = `${functionId} ${register}`
    if (first.has(key)) renames.set(name, first.get(key))
    else first.set(key, name)
  }
  renameVariables(tree, renames)
  return renames
}
