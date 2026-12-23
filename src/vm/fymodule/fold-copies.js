import * as t from '@babel/types'
import { Frame } from './fold-frame.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { dynamicScope } from './host-names/host-names.js'
import { programPath } from './syntax/program-path.js'

// The copy fold of the temporaries: each copy `a = b;` of a host temporary whose source keeps its
// value read as the source, once the read-once folds have settled.

// Whether the whole statement `first`, a statement of a list, runs before `later` on every path:
// `later` stands in a later statement of the same list, at any depth, with no function between. A
// list runs its statements in order and is entered only at its start, so reaching `later` passed
// `first` in the same run of the list.
function runsBefore(first, later) {
  if (!Array.isArray(first.container)) return false
  for (let p = later; p && p !== first.parentPath; p = p.parentPath) {
    if (p.parentPath === first.parentPath && p.listKey === first.listKey)
      return p.key > first.key
    if (p.isFunction()) return false
  }
  return false
}

// Whether the value of `source`, a binding of the function `fn`, is the same at the copy statement
// `copy` and after it: a parameter never written, or a variable of the function
// (`isFunctionVariable`) written nowhere or once, by a whole statement (an expression statement or its declaration) that runs before the copy (`runsBefore`).
// A single write before the copy on every path cannot run again between the copy and a read the
// copy runs before: running it again re-enters its list, and so passes the copy again.
function fixedSource(source, fn, copy) {
  if (source.scope !== fn.scope) return false
  if (source.kind === 'param') return !source.constantViolations.length
  if (!isFunctionVariable(source)) return false
  const writes = source.constantViolations.map((w) =>
    w.isAssignmentExpression() &&
    w.parentPath.isExpressionStatement() &&
    w.parentPath.node.expression === w.node
      ? w.parentPath
      : null,
  )
  if (source.path.isVariableDeclarator() && source.path.node.init)
    writes.push(source.path.parentPath)
  if (!writes.length) return true
  return writes.length === 1 && writes[0] && runsBefore(writes[0], copy)
}

// The copy of host temporary `binding` in `frame`, or null: `{ binding, source, statement, reads }`.
// A copy is `a = b;`, a whole expression statement of a list, the only write of `a`, run before
// every read of `a` (`runsBefore`); `b` a parameter or host variable of the same function whose value is
// fixed from before the copy on (`fixedSource`) and that each read of `a` names alike. No
// `arguments` in the function, which aliases a sloppy function's parameters.
function copyOf(binding, frame) {
  const { fn, mentionsArguments } = frame
  if (mentionsArguments || binding.constantViolations.length !== 1) return null
  if (binding.path.isVariableDeclarator() && binding.path.node.init) return null
  const write = binding.constantViolations[0]
  if (
    !write.isAssignmentExpression({ operator: '=' }) ||
    !write.get('right').isIdentifier()
  )
    return null
  const statement = write.parentPath
  if (!statement.isExpressionStatement() || !Array.isArray(statement.container))
    return null
  const { name } = write.node.right
  const source = write.scope.getBinding(name)
  if (!source || source === binding || !fixedSource(source, fn, statement))
    return null
  const reads = binding.referencePaths
  if (
    !reads.length ||
    !reads.every(
      (read) =>
        runsBefore(statement, read) && read.scope.getBinding(name) === source,
    )
  )
    return null
  return { binding, source, statement, reads }
}

// The copies under `root` (`copyOf`), each read on the tree as it is: with `claim`, none whose copy
// or source is another taken copy's, so each fold's proof still holds once the others are made.
function copiesOf(root, claim) {
  const copies = []
  const taken = new Set()
  root.traverse({
    Function(fn) {
      if (dynamicScope(fn.node)) return
      const frame = new Frame('host', fn)
      for (const binding of Object.values(fn.scope.bindings)) {
        if (!frame.holds(binding)) continue
        const copy = copyOf(binding, frame)
        if (!copy) continue
        if (claim) {
          if (taken.has(binding) || taken.has(copy.source)) continue
          taken.add(binding)
          taken.add(copy.source)
        }
        copies.push(copy)
      }
    },
  })
  return copies
}

// One copy pass: every read of each copy written as its source. The copy's write, now unread, is
// left to the unread-write removal. Returns how many copies were folded.
export function copyPass(root) {
  root.scope.crawl()
  const copies = copiesOf(root, true)
  for (const { source, reads } of copies)
    for (const read of reads)
      read.replaceWith(t.identifier(source.identifier.name))
  return copies.length
}

/**
 * The copies left in `ast` that the host runs' copy fold takes (`copyOf`): the census's `copies`
 * axis, which reads zero once every such copy is folded.
 */
export function countCopies(ast) {
  const program = programPath(ast)
  return copiesOf(program, false).length
}
