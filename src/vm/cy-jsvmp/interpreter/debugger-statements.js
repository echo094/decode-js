import * as t from '@babel/types'

// The `debugger` the encoder puts first in every braced branch of an `if`. It adds one to all of them or
// to none, so a file with a branch that has none was not treated, and each `debugger` in it is its own.

function branchesOf(tree) {
  const branches = []
  t.traverseFast(tree, (node) => {
    if (!t.isIfStatement(node)) return
    for (const branch of [node.consequent, node.alternate])
      if (t.isBlockStatement(branch)) branches.push(branch)
  })
  return branches
}

/** Removes the added statements in place; one at any other place stays. */
export function removeAddedDebuggers(tree) {
  const branches = branchesOf(tree)
  if (!branches.every(({ body }) => t.isDebuggerStatement(body[0]))) return
  for (const { body } of branches) body.shift()
}
