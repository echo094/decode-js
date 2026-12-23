import * as t from '@babel/types'
import { quietPrefix } from './getter-order.js'
import { alwaysBefore, writesOf, writtenValue } from './recipe-entries.js'
import { memberRead } from './table-reads.js'
import {
  bodyStatement,
  constantsOf,
  dropDeclarators,
  findDecodes,
  outerFunctions,
  removeUnits,
} from './string-tables.js'
import { identifierNames, nodesUnder } from './syntax/walks.js'
import { dynamicScope } from './host-names/host-names.js'

// After the string recipes: the strings the program decodes in place, a loop over a literal's
// characters writing one string, each written as that string. Every statement list inside an
// outer function is evaluated as the tables' body is (`findDecodes` in `string-tables.js`), over
// the outer function's constants known there; a name a unit last wrote a string that code after
// the run reads is a result, and the units its value needs go where nothing else reads what they
// wrote. The result's unit becomes the result's one write.

// The statement lists inside `outer`, each after the lists it holds (its body last).
function statementLists(outer) {
  const lists = []
  outer.traverse({
    BlockStatement: {
      exit(path) {
        lists.push(path)
      },
    },
  })
  return lists
}

// The outer constants each function inside `outer` mentions itself: a Map from the function's
// node to the Set of names.
function mentionsByFunction(outer, constants) {
  const out = new Map()
  for (const name of constants.keys()) {
    for (const ref of outer.scope.getOwnBinding(name).referencePaths) {
      const holder = ref.getFunctionParent()
      if (!holder || holder.node === outer.node) continue
      if (!out.has(holder.node)) out.set(holder.node, new Set())
      out.get(holder.node).add(name)
    }
  }
  return out
}

// The names known in the statement list `list` of `outer`, each `{ name, value, from }` (known
// from the list's statement at `from` on). In `outer`'s body a constant is known from the
// statement after its write, in a block of `outer` from its start when the body statement holding
// the block comes after the write; in a function inside, a constant the function mentions is
// known where the quiet prefix with that constant hot passes its write: the function is then hot,
// and cannot run before the prefix ends (`clearOf`). A name the list resolves to another binding
// is not the constant.
function knownIn(outer, list, constants, mentions, clearOf) {
  const own = (name) =>
    list.scope.getBinding(name) === outer.scope.getOwnBinding(name)
  const holder = list.getFunctionParent()
  if (holder.node === outer.node) {
    const body = list.node === outer.node.body
    const limit = body ? Infinity : bodyStatement(outer, list).key
    return [...constants]
      .filter(([name, c]) => c.at < limit && own(name))
      .map(([name, c]) => ({
        name,
        value: c.value,
        from: body ? c.at + 1 : 0,
      }))
  }
  return [...(mentions.get(holder.node) ?? [])]
    .filter((name) => own(name) && constants.get(name).at < clearOf(name))
    .map((name) => ({ name, value: constants.get(name).value, from: 0 }))
}

// Whether the decode `decode` shares a node with a decode already taken: one of its units lies
// in a taken unit, or holds one.
function overlaps(decode, taken, covered) {
  for (const unit of [decode.node, ...decode.closure]) {
    if (covered.has(unit)) return true
    if (nodesUnder(unit).some((n) => taken.has(n))) return true
  }
  return false
}

// Writes the result's unit as the result's one write: a declarator's value, an expression's
// assignment, a statement's expression statement.
function writeResult(path, decode) {
  const literal = t.stringLiteral(decode.value)
  if (path.isVariableDeclarator()) path.node.init = literal
  else {
    const write = t.assignmentExpression(
      '=',
      t.identifier(decode.name),
      literal,
    )
    path.replaceWith(path.isStatement() ? t.expressionStatement(write) : write)
  }
}

// What `outer` knows of its constants: the constants, each function's own mentions of them, and
// the quiet prefix's end with a constant hot, computed once per constant.
function knowledge(outer, captures) {
  const constants = constantsOf(outer)
  const mentions = mentionsByFunction(outer, constants)
  const clears = new Map()
  const clearOf = (name) => {
    if (!clears.has(name)) {
      const hot = [outer.scope.getOwnBinding(name)]
      clears.set(name, quietPrefix(outer, hot, captures, new Set()).clear)
    }
    return clears.get(name)
  }
  return { constants, mentions, clearOf }
}

// Decodes the strings decoded in place inside the outer function `outer`; returns the census.
function decodeIn(outer, captures) {
  const { constants, mentions, clearOf } = knowledge(outer, captures)
  const taken = new Set()
  const covered = new Set()
  const kept = []
  let refused = 0
  for (const list of statementLists(outer)) {
    const holder = list.getFunctionParent()
    const { found, refused: dead } = findDecodes(holder, list.node.body, {
      known: knownIn(outer, list, constants, mentions, clearOf),
      results: 'strings',
    })
    refused += dead
    for (const decode of found) {
      if (overlaps(decode, taken, covered)) {
        refused++
        continue
      }
      kept.push({ ...decode, holder })
      const units = [decode.node, ...decode.closure]
      units.forEach((unit) => taken.add(unit))
      units.flatMap(nodesUnder).forEach((node) => covered.add(node))
    }
  }
  if (!kept.length) return { decoded: 0, refused }
  const results = new Map(kept.map((d) => [d.node, d]))
  const paths = new Map()
  outer.traverse({
    enter(path) {
      if (results.has(path.node)) paths.set(path.node, path)
    },
  })
  const gone = new Set()
  const names = new Map()
  for (const decode of kept) {
    if (!names.has(decode.holder)) names.set(decode.holder, new Set())
    for (const unit of [decode.node, ...decode.closure])
      for (const name of identifierNames(unit))
        names.get(decode.holder).add(name)
    writeResult(paths.get(decode.node), decode)
    for (const unit of decode.closure) gone.add(unit)
  }
  removeUnits(outer, gone)
  for (const [holder, used] of names)
    dropDeclarators(holder, used, { crawl: false })
  return { decoded: kept.length, refused }
}

// The string the operand at `path` is where `call` (a path) runs, or null: a string literal; an
// outer constant known at the statement holding `call` (`knownIn`); or a name written
// once by a string literal, that write always before `path`.
function stringAt(path, call, outer, know) {
  if (path.isStringLiteral()) return path.node.value
  if (!path.isIdentifier()) return null
  const name = path.node.name
  const binding = path.scope.getBinding(name)
  if (!binding) return null
  if (binding === outer.scope.getOwnBinding(name) && know.constants.has(name)) {
    let statement = call
    while (statement.parentPath && !statement.parentPath.isBlockStatement())
      statement = statement.parentPath
    const list = statement.parentPath
    if (!list || !Array.isArray(statement.container)) return null
    const { constants, mentions, clearOf } = know
    const known = knownIn(outer, list, constants, mentions, clearOf).find(
      (k) => k.name === name && k.from <= statement.key,
    )
    return typeof known?.value === 'string' ? known.value : null
  }
  if (binding.kind === 'param') return null
  const writes = writesOf(binding)
  if (writes.length !== 1) return null
  const value = writtenValue(writes[0])
  if (!value?.isStringLiteral() || !alwaysBefore(writes[0], path)) return null
  return value.node.value
}

// The parts of the split list the call `call` (a path) makes, `o[k](s)` with `k` the string
// `"split"` and `o` and `s` strings (`stringAt`), or null.
function splitParts(call, outer, know) {
  if (!call.isCallExpression() || call.node.arguments.length !== 1) return null
  const callee = call.get('callee')
  if (!callee.isMemberExpression()) return null
  const key = callee.node.computed
    ? stringAt(callee.get('property'), call, outer, know)
    : callee.node.property.name
  if (key !== 'split') return null
  const object = stringAt(callee.get('object'), call, outer, know)
  const separator = stringAt(call.get('arguments.0'), call, outer, know)
  if (object === null || separator === null) return null
  return object.split(separator)
}

// Whether the write `write` (a declarator or an `=` assignment) is a unit whose value goes
// nowhere: a declarator, or an assignment that is a whole expression statement.
function unitWrite(write) {
  return (
    write.isVariableDeclarator() ||
    (write.isAssignmentExpression({ operator: '=' }) &&
      write.parentPath.isExpressionStatement())
  )
}

// The split lists inside the outer function `outer`: each name written once, as a unit, by a
// string's split (`splitParts`, over what `outer` knows of its constants), every mention a member read by a number literal naming a part,
// in the write's function and always after it. Each read is written as its part and the write
// goes. Returns the census: the lists decoded, and the lists kept with all their mentions member
// reads but a read unproved.
function decodeSplitLists(outer, captures) {
  const know = knowledge(outer, captures)
  const lists = []
  let kept = 0
  outer.traverse({
    CallExpression(call) {
      const parts = splitParts(call, outer, know)
      if (!parts) return
      const write = call.parentPath
      const id = write.isVariableDeclarator()
        ? write.node.id
        : write.isAssignmentExpression({ operator: '=' }) &&
          call.key === 'right' &&
          write.node.left
      if (!t.isIdentifier(id)) return
      const binding = write.scope.getBinding(id.name)
      if (!binding || binding.kind === 'param' || binding.kind === 'module')
        return
      const writes = writesOf(binding)
      if (writes.length !== 1 || writes[0].node !== write.node) return
      if (!unitWrite(write) || !binding.referencePaths.every(memberRead)) return
      const fn = write.getFunctionParent()
      const proved = binding.referencePaths.every((ref) => {
        const member = ref.parentPath
        const index = member.node.property
        return (
          member.node.computed &&
          t.isNumericLiteral(index) &&
          Number.isInteger(index.value) &&
          index.value >= 0 &&
          index.value < parts.length &&
          ref.getFunctionParent()?.node === fn?.node &&
          alwaysBefore(write, ref)
        )
      })
      if (!proved || dynamicScope(fn?.node ?? outer.node)) {
        kept++
        return
      }
      lists.push({ write, binding, parts })
    },
  })
  for (const { write, binding, parts } of lists) {
    for (const ref of binding.referencePaths)
      ref.parentPath.replaceWith(
        t.stringLiteral(parts[ref.parent.property.value]),
      )
    if (write.isVariableDeclarator()) write.node.init = null
    else write.parentPath.remove()
  }
  if (lists.length) outer.scope.getProgramParent().crawl()
  return { decoded: lists.length, kept }
}

/**
 * Decodes, in place, the strings each outer function of `ast` with no `with` or direct `eval`
 * decodes in place: each result a run of a statement list proves (a loop over a literal's
 * characters, say) is written as its string, and the units it needed go. `captures` are the
 * built-in capture recovery's (`recoverBuiltinCaptures`), naming the bound `call` and `bind` the
 * order proof reads. Then each split list read only by literal index (`"a/b".split("/")`, held by a
 * name written once) has its reads written as the parts, and its write goes. Returns the census:
 * the results decoded and refused, and the split lists decoded and kept.
 */
export function decodeInlineStrings(ast, captures = []) {
  const census = { decoded: 0, refused: 0, lists: { decoded: 0, kept: 0 } }
  for (const outer of outerFunctions(ast)) {
    if (!t.isBlockStatement(outer.node.body) || dynamicScope(outer.node))
      continue
    const { decoded, refused } = decodeIn(outer, captures)
    census.decoded += decoded
    census.refused += refused
    const lists = decodeSplitLists(outer, captures)
    census.lists.decoded += lists.decoded
    census.lists.kept += lists.kept
  }
  return census
}
