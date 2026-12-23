import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { declines } from '../decline.js'
import { freshNames } from './builtin-captures.js'
import { CallForms } from './call-forms.js'
import { SELECTOR_TESTS, specialize } from './selector-specialization.js'
import { isSlotVariable } from './slot-arrays/slot-arrays.js'
import { contextNodes } from './syntax/walks.js'
import { dynamicScope } from './host-names/host-names.js'

// After vm-switch: each merged function split into one function per selector its callers pass. A
// merged function takes a selector parameter read once, by a selector written once from it,
// `S = p - K`, and tested only against number literals; once its flattening is undone, those tests
// choose what it runs. For each literal selector a mention passes, the function is specialized:
// `S` is that constant, every test it decides is folded and the dead branches go. Each mention
// then names its own function and drops the selector: a call through the bound `call`
// `n(F, t, k, …)`, a direct call `F(k, …)`, a bind through the captured `call` and `bind`
// `n(X, t, B, F, u, k, …)`. A function any mention of which is not one of these, or which reads
// `this`, `arguments` or its own name, stays merged whole.

const { decline, accepted, refused } = declines('fymodule-frontend')

// The literal side of a selector test `S op <number>` or `<number> op S`, or null.
function testedLiteral(read) {
  const test = read.parentPath
  if (!test.isBinaryExpression() || !SELECTOR_TESTS.has(test.node.operator))
    return null
  const other = test.node.left === read.node ? test.node.right : test.node.left
  return t.isNumericLiteral(other) ? other : null
}

// The statement `S = p - K` that is a parameter binding's only use: `{ write, offset }`, or null.
function selectorWrite(binding) {
  if (binding?.kind !== 'param') return null
  if (binding.referencePaths.length !== 1 || binding.constantViolations.length)
    return null
  const [read] = binding.referencePaths
  const minus = read.parentPath
  if (
    !minus.isBinaryExpression({ operator: '-' }) ||
    minus.node.left !== read.node ||
    !t.isNumericLiteral(minus.node.right)
  )
    return null
  const write = minus.parentPath
  if (
    !write.isAssignmentExpression({ operator: '=' }) ||
    write.node.right !== minus.node ||
    !t.isIdentifier(write.node.left) ||
    !write.parentPath.isExpressionStatement()
  )
    return null
  return { write, offset: minus.node.right.value }
}

// The selector `S` written by `write` in `fn`: declared there without initializer, written only
// there, every read a test against a number literal in `fn`'s own code. Its binding, or null.
function selectorBinding(write, fn) {
  const selector = write.scope.getBinding(write.node.left.name)
  if (
    !selector?.path.isVariableDeclarator() ||
    selector.path.node.init ||
    selector.scope.getFunctionParent() !== fn.scope ||
    selector.constantViolations.length !== 1 ||
    selector.constantViolations[0] !== write
  )
    return null
  const tests = selector.referencePaths
  const tested = (read) =>
    testedLiteral(read) && read.getFunctionParent()?.node === fn.node
  return tests.length && tests.every(tested) ? selector : null
}

/**
 * The merged function `fn` (a function path) is, or null: `{ index, offset, write, declarator,
 * block, tests }`, the selector parameter's position, `K` of `S = p - K`, the statement writing
 * `S`, its declarator, the block declaring it (or null), and the tests reading it.
 */
function readMergedFunction(fn) {
  if (!t.isBlockStatement(fn.node.body)) return null
  for (const [index, param] of fn.node.params.entries()) {
    if (!t.isIdentifier(param)) continue
    const found = selectorWrite(fn.scope.getOwnBinding(param.name))
    const selector = found && selectorBinding(found.write, fn)
    if (!selector) continue
    const block = selector.path.parentPath.parentPath
    return {
      index,
      offset: found.offset,
      write: found.write.parentPath.node,
      declarator: selector.path.node,
      block: block.isBlockStatement() ? block.node : null,
      tests: selector.referencePaths.map((read) => read.parentPath.node),
    }
  }
  return null
}

// Whether the function's own code reads `this`, `arguments` or `new.target`.
function readsOwnContext(fn) {
  return contextNodes(fn.body).some(
    (node) =>
      t.isThisExpression(node) ||
      t.isMetaProperty(node) ||
      t.isIdentifier(node, { name: 'arguments' }),
  )
}

// The holder of a merged function declaration: its own binding, never written again.
function declaredHolder(fn) {
  const binding = fn.parentPath.scope.getBinding(fn.node.id.name)
  if (binding.scope.path.isProgram())
    decline('merged-function-global', 'The merged function is a global')
  if (binding.constantViolations.length)
    decline('merged-function-written', 'The merged function is written again')
  return { statement: fn, mentions: binding.referencePaths }
}

// The holder of a merged function written `X = function …;` into a slot variable (the slot
// recovery's record): that write its only one, its mentions every read of `X`.
function variableHolder(fn) {
  const write = fn.parentPath
  if (
    !write.isAssignmentExpression({ operator: '=' }) ||
    write.node.right !== fn.node ||
    !write.parentPath.isExpressionStatement() ||
    !t.isIdentifier(write.node.left)
  )
    decline(
      'merged-function-holder',
      'The merged function is not written into a slot variable',
    )
  const binding = write.scope.getBinding(write.node.left.name)
  if (!binding || !isSlotVariable(binding.identifier))
    decline(
      'merged-function-holder',
      'The merged function is not written into a slot variable',
    )
  if (
    binding.constantViolations.length !== 1 ||
    binding.constantViolations[0] !== write
  )
    decline('merged-function-written', 'Its variable is written again')
  return {
    statement: write.parentPath,
    mentions: binding.referencePaths,
    declarator: binding.path,
  }
}

class Splitting extends CallForms {
  // How the function is held: `{ statement, mentions }`, the statement defining it and the paths
  // naming it elsewhere.
  holder(fn) {
    return fn.isFunctionDeclaration() ? declaredHolder(fn) : variableHolder(fn)
  }

  // A mention as `{ kind, call, at, value }`: the call it is in, the position of its selector
  // argument and the node to replace by the split function's name.
  mention(path, index) {
    const form = this.formOf(path)
    if (!form)
      decline('merged-function-mention', 'A mention is no call or bind of it')
    const at = form.first + index
    const args = form.call.node.arguments
    if (
      args.length <= at ||
      args.slice(0, at + 1).some((a) => t.isSpreadElement(a)) ||
      !t.isNumericLiteral(args[at])
    )
      decline(
        'merged-function-selector',
        'A mention passes no literal selector',
      )
    return {
      kind: form.kind,
      at,
      call: form.call.node,
      value: form.value,
      mentioned: path.node,
    }
  }

  split(fn, merged, fresh) {
    if (fn.node.async || fn.node.generator)
      decline(
        'merged-function-kind',
        'The merged function is async or a generator',
      )
    if (fn.node.params.some((param) => !t.isIdentifier(param)))
      decline(
        'merged-function-params',
        'A parameter is a pattern, a default or a rest',
      )
    if (readsOwnContext(fn.node))
      decline('merged-function-context', 'The function reads this or arguments')
    if (dynamicScope(fn.node.body))
      decline(
        'merged-function-dynamic-scope',
        'A direct eval or with reads its names',
      )
    if (fn.isFunctionExpression() && fn.node.id) {
      const own = fn.scope.getOwnBinding(fn.node.id.name)
      if (own?.kind === 'local' && own.referencePaths.length)
        decline('merged-function-own-name', 'The function reads its own name')
    }
    const { statement, mentions, declarator } = this.holder(fn)
    if (!mentions.length) return null
    const found = mentions.map((path) => this.mention(path, merged.index))
    const selectors = [
      ...new Set(found.map((m) => m.call.arguments[m.at].value)),
    ].sort((a, b) => a - b)
    const base = fn.node.id?.name ?? statement.node.expression.left.name
    const names = new Map(selectors.map((v) => [v, fresh(`${base}_${v}`)]))
    const forms = { direct: 0, bind: 0 }
    for (const m of found) {
      const name = t.identifier(names.get(m.call.arguments[m.at].value))
      m.call.arguments.splice(m.at, 1)
      if (m.kind === 'direct') m.call.callee = name
      else {
        const at = m.call.arguments.indexOf(m.mentioned)
        m.call.arguments[at] = name
      }
      forms[m.kind]++
    }
    const functions = selectors.map((v) =>
      specialize(fn.node, merged, v, names.get(v)),
    )
    if (fn.isFunctionDeclaration()) statement.replaceWithMultiple(functions)
    else {
      // Nothing names the slot variable any longer.
      declarator.remove()
      statement.replaceWith(
        t.variableDeclaration(
          'var',
          functions.map((f) =>
            t.variableDeclarator(t.identifier(f.id.name), f),
          ),
        ),
      )
    }
    return { written: functions.length, mentions: forms }
  }
}

// The program path and every merged function path in it, scopes read afresh.
function mergedFunctions(ast) {
  traverse.cache.clear()
  const found = []
  traverse(ast, {
    Function(path) {
      const merged = readMergedFunction(path)
      if (merged) found.push({ path, merged })
    },
  })
  return found
}

/**
 * How many merged functions `ast` holds, by `readMergedFunction`.
 */
export function countMergedFunctions(ast) {
  return mergedFunctions(ast).length
}

/**
 * Splits, in place, each merged function of `ast` into one function per selector its mentions
 * pass, reading the bound `call` and the captured `bind` from `captures` (the built-in capture
 * recovery's). Returns the census: `found`, `split`, `kept` (no mention), `refusals` (each `{ code,
 * message, line }`), `written` (functions made) and `mentions` (rewritten, by form).
 */
export function splitMergedFunctions(ast, captures = []) {
  const splitting = new Splitting(captures)
  const census = {
    found: 0,
    split: 0,
    kept: 0,
    refusals: [],
    written: 0,
    mentions: { direct: 0, bind: 0 },
  }
  const done = new Set()
  for (;;) {
    const next = mergedFunctions(ast).find(({ path }) => !done.has(path.node))
    if (!next) break
    const { path, merged } = next
    done.add(path.node)
    census.found++
    const line = path.node.loc
      ? `${path.node.loc.start.line}:${path.node.loc.start.column}`
      : null
    let record
    try {
      record = accepted(splitting.split(path, merged, freshNames(ast)))
    } catch (error) {
      record = refused(error, { fallback: 'unexpected-exception' })
    }
    if (!record.ok) {
      census.refusals.push({ ...record.diagnostic, line })
      continue
    }
    if (!record.result) {
      census.kept++
      continue
    }
    census.split++
    census.written += record.result.written
    for (const [kind, count] of Object.entries(record.result.mentions))
      census.mentions[kind] += count
  }
  return census
}
