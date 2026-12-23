import { heldFunction, holderOf } from './held-functions.js'
import { quiet } from './quiet-values.js'
import { isSplitFunction } from './selector-specialization.js'

// A merged function takes every parameter any of the functions merged into it had, and each function
// its split writes keeps the list: a parameter its copy never reads is the merge's. It goes, with the
// argument every call passes there. Only a split function's, by the split's mark: the split proved
// that every mention is a call or bind and that its code sees neither `arguments` nor its own list.
// Another function's unread parameter is the program's.

// The split functions under the program path `program` with a parameter nothing reads or writes, as
// `{ fn, unread }`, the function's path and those parameters' identifiers. The scopes are read as
// they are.
function splitFunctions(program) {
  const found = []
  program.traverse({
    Function(fn) {
      if (!isSplitFunction(fn.node)) return
      const unread = fn.node.params.filter((param) => {
        const binding = fn.scope.getOwnBinding(param.name)
        return (
          binding?.identifier === param &&
          !binding.referencePaths.length &&
          !binding.constantViolations.length
        )
      })
      if (unread.length) found.push({ fn, unread })
    },
  })
  return found
}

// Every mention of the function at `fn` as its form (`CallForms#formOf`), by its holder's name and by
// its own name inside it; null when one is no call or bind, or nothing holds it once.
function mentionForms(fn, forms) {
  const holder = holderOf(fn)
  if (!holder || heldFunction(holder) !== fn) return null
  const own =
    fn.isFunctionExpression() && fn.node.id
      ? fn.scope.getOwnBinding(fn.node.id.name)
      : null
  const mentions = [
    ...holder.referencePaths,
    ...(own?.kind === 'local' ? own.referencePaths : []),
  ].map((path) => forms.formOf(path))
  return mentions.every(Boolean) ? mentions : null
}

// Whether the call or bind `form` lets the parameter at `index` go, `last` when it ends the list:
// no spread hides which argument it takes, and the argument is quiet. A bind that passes none leaves
// it to the bound function's callers, who pass by position, so only the last can go.
function lets(form, index, last, forms, proved) {
  const args = form.call.get('arguments')
  const at = form.first + index
  if (args.slice(0, at + 1).some((arg) => arg.isSpreadElement())) return false
  if (at < args.length) return quiet(args[at], forms, proved)
  return form.kind === 'direct' || last
}

/**
 * Drops, in place, each parameter of a split function (`isSplitFunction`) that nothing reads or
 * writes, with the argument each call and bind of the function passes there, where every one of them
 * allows it. The scopes under `program` must be the tree's; they are stale after a drop. `forms` and
 * `proved` are the unread stage's. Returns how many parameters went.
 */
export function dropUnreadParameters(program, forms, proved) {
  let dropped = 0
  for (const { fn, unread } of splitFunctions(program)) {
    const mentions = mentionForms(fn, forms)
    if (!mentions) continue
    // From the last on, so a dropped one leaves the one before it last.
    for (const param of unread.reverse()) {
      const { params } = fn.node
      const index = params.indexOf(param)
      const last = index === params.length - 1
      if (!mentions.every((form) => lets(form, index, last, forms, proved)))
        continue
      for (const { call, first } of mentions)
        call.node.arguments.splice(first + index, 1)
      params.splice(index, 1)
      dropped++
    }
  }
  return dropped
}

/**
 * How many parameters of split functions nothing under the program path `program` reads or writes,
 * its scopes read afresh.
 */
export function countUnreadParameters(program) {
  program.scope.crawl()
  return splitFunctions(program).reduce((n, { unread }) => n + unread.length, 0)
}
