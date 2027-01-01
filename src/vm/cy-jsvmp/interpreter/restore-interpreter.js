import traverse from '@babel/traverse'
import { findGuard, restoreSwitch } from './handler-tree.js'
import { restoreNumbers } from './hoisted-numbers.js'
import { restoreTables } from './data-tables.js'
import { removeAddedDebuggers } from './debugger-statements.js'
import { separateNames } from './own-names.js'
import { restoreSpelling } from './plain-spelling.js'
import { splitExpressions } from './split-expressions.js'
import { restoreMethodCalls } from './bound-names.js'
import { findStack, restoreStacks } from './stack-methods.js'
import { readStackClass } from './stack-class.js'
import { removeDecoys } from './decoys.js'
import { encloseProgram } from './enclose-program.js'

// Each step changes the tree, so the next one reads its names from a fresh pass over it.
function freshFunction(ast, node) {
  traverse.cache.clear()
  let found
  traverse(ast, {
    FunctionDeclaration(path) {
      if (path.node !== node) return
      found = path
      path.stop()
    },
  })
  return found
}

/**
 * Undoes what a minifier and the encoder's obfuscating editions do to an interpreter, the last one
 * first, so that the tree has the form the plain edition ships. What the encoder adds is looked for only
 * in a file with a handler tree.
 */
export function restoreInterpreter(ast) {
  removeAddedDebuggers(ast)
  restoreSpelling(ast)
  separateNames(ast)
  splitExpressions(ast)
  restoreNumbers(ast)
  traverse.cache.clear()
  const disguised = findGuard(ast)
  if (!disguised) return
  const { node } = disguised.fn
  restoreTables(ast)
  traverse.cache.clear()
  const dispatch = restoreSwitch(findGuard(ast))
  const { stack, made } = findStack(freshFunction(ast, node))
  restoreMethodCalls(freshFunction(ast, node), stack)
  // A call through such a name could do anything, so what stood around one is taken apart only now.
  splitExpressions(ast)
  removeDecoys(dispatch, stack, readStackClass(made.path.node).idle)
  const fn = freshFunction(ast, node)
  restoreStacks(fn, stack, findStack(fn).made)
  encloseProgram(ast.program, node)
  traverse.cache.clear()
}
