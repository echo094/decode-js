import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { evaluatedBefore } from './fold-order.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { Evaluation, STRING, attempt } from './string-evaluator.js'
import { foldTableReads } from './table-reads.js'
import { identifierNames } from './syntax/walks.js'
import { dynamicScope } from './host-names/host-names.js'

// After vm-switch: the outer function's string tables, each an array of strings its own statements
// decode from a literal by a loop, written as the array, and the reads of each, directly with a
// literal index or through a getter, written as the string they read. The statements are evaluated
// in order over constants (`string-evaluator.js`); a name written an array of strings that other
// code reads is a table, and the statements whose writes its value needs, back from its write, are
// its decode. The decode goes where nothing else reads or writes the names it writes; a read folds
// where the table is never written again and no read can run before its write (`getter-order.js`).

// The functions no other function encloses, as paths.
export function outerFunctions(ast) {
  const found = []
  traverse(ast, {
    Function(path) {
      found.push(path)
      path.skip()
    },
  })
  return found
}

// The statement of `fn`'s body holding the path `at`, or null.
export function bodyStatement(fn, at) {
  return at.find((p) => p.parentPath?.node === fn.node.body) ?? null
}

// The constant a name's one write gives it: a string, number or boolean literal, or the global
// `String` (assumed the built-in, as the prelude assumes its globals).
function constantOf(node, scope) {
  if (t.isStringLiteral(node) || t.isNumericLiteral(node))
    return { value: node.value }
  if (t.isBooleanLiteral(node)) return { value: node.value }
  if (t.isIdentifier(node, { name: 'String' }) && !scope.getBinding('String'))
    return { value: STRING }
  return null
}

// The names of `fn` written once, always by one statement of its body, a constant: a Map from
// name to `{ value, at }`, `at` the index of that statement.
export function constantsOf(fn) {
  const out = new Map()
  for (const [name, binding] of Object.entries(fn.scope.bindings)) {
    if (!isFunctionVariable(binding)) continue
    const init = binding.path.isVariableDeclarator() && binding.path.node.init
    const writes = [
      ...(init ? [binding.path] : []),
      ...binding.constantViolations,
    ]
    if (writes.length !== 1) continue
    const write = writes[0]
    const value = init
      ? write.node.init
      : write.isAssignmentExpression({ operator: '=' }) && write.node.right
    const constant = value && constantOf(value, fn.scope)
    const statement = constant && bodyStatement(fn, write)
    if (!statement || !alwaysWrites(statement.node, write.node)) continue
    out.set(name, { value: constant.value, at: statement.key })
  }
  return out
}

// Whether running `statement` always runs the write `write`: a declarator of a `var` statement, or
// an assignment its expression always evaluates.
export function alwaysWrites(statement, write) {
  if (t.isVariableDeclaration(statement))
    return statement.declarations.includes(write)
  return (
    t.isExpressionStatement(statement) &&
    (statement.expression === write ||
      evaluatedBefore(statement.expression, write) !== null)
  )
}

// Whether a value is an array of strings: a table's value.
const stringArray = (value) =>
  Array.isArray(value) && value.every((v) => typeof v === 'string')

// The parts a statement runs one after another, each a unit of the evaluation with the method
// that runs it: a `var` statement's declarators, an expression statement's sequence items or its
// one expression, else the statement.
function unitsOf(statement) {
  if (t.isVariableDeclaration(statement, { kind: 'var' }))
    return statement.declarations.map((node) => ({ node, method: 'declare' }))
  if (t.isExpressionStatement(statement)) {
    const { expression } = statement
    const items = t.isSequenceExpression(expression)
      ? expression.expressions
      : [expression]
    return items.map((node) => ({ node, method: 'value' }))
  }
  return [{ node: statement, method: 'run' }]
}

// The name a unit writes whole (a declarator with a value, `name = …`), or null.
function wholeWrite(unit) {
  if (t.isVariableDeclarator(unit) && unit.init && t.isIdentifier(unit.id))
    return unit.id.name
  if (
    t.isAssignmentExpression(unit, { operator: '=' }) &&
    t.isIdentifier(unit.left)
  )
    return unit.left.name
  return null
}

// The names a unit assigns, updates or declares with a value.
function writesOf(unit) {
  const out = new Set()
  t.traverseFast(unit, (node) => {
    if (t.isAssignmentExpression(node) && t.isIdentifier(node.left))
      out.add(node.left.name)
    if (t.isUpdateExpression(node) && t.isIdentifier(node.argument))
      out.add(node.argument.name)
    if (t.isVariableDeclarator(node) && node.init) out.add(node.id.name)
  })
  return out
}

// The names a unit just run wrote that may be a decode's result, by kind: for `tables`, a whole
// write of an array of strings; for `strings`, each name whose last write the unit ran and whose
// value is a string.
function resultsOf(unit, evaluation, kind) {
  if (kind === 'tables') {
    const name = wholeWrite(unit)
    return name && stringArray(evaluation.values.get(name)) ? [name] : []
  }
  const out = []
  for (const [name, writer] of evaluation.writer)
    if (writer === unit && typeof evaluation.values.get(name) === 'string')
      out.push(name)
  return out
}

// One evaluation over consecutive statements of one statement list of `fn`: the units it ran
// whole (`done`), and each result of kind `kind` a unit wrote, with its value then
// (`candidates`).
class Run {
  constructor(fn, names, kind) {
    this.fn = fn
    this.evaluation = new Evaluation(names)
    this.kind = kind
    this.done = new Set()
    this.candidates = []
  }

  // Whether `path` lies outside the units the run ran whole.
  outside(path) {
    return !path.find((p) => this.done.has(p.node))
  }

  // Runs the statement's units; returns whether the evaluation ran them all.
  run(statement) {
    for (const { node, method } of unitsOf(statement)) {
      this.evaluation.unit = node
      const ran = attempt(this.evaluation, method, node)
      if (!ran || (method === 'run' && ran.result)) return false
      this.done.add(node)
      for (const name of resultsOf(node, this.evaluation, this.kind)) {
        const value = this.evaluation.values.get(name)
        this.candidates.push({
          name,
          node,
          value: Array.isArray(value) ? [...value] : value,
        })
      }
    }
    return true
  }
}

// The decode of the candidate `table` of the ended run `run`: the units whose writes its value
// read, back through what they read, a constant other code uses left out (it is known there);
// null when it is no table (its value is not the name's last, or no code outside reads it) or
// has nothing to decode. `constants` are the names known to the run without a write of its own,
// resolved from `fn`'s scope.
function decodeOf(run, table, constants) {
  const { fn, evaluation } = run
  const binding = fn.scope.getOwnBinding(table.name)
  if (!isFunctionVariable(binding) || constants.has(table.name)) return null
  if (evaluation.writer.get(table.name) !== table.node) return null
  if (!binding.referencePaths.some((p) => run.outside(p))) return null
  const shared = (name) => {
    const constant = constants.has(name) && fn.scope.getBinding(name)
    return (
      !!constant &&
      [...constant.referencePaths, ...constant.constantViolations].some((p) =>
        run.outside(p),
      )
    )
  }
  const closure = new Set()
  const queue = [table.node]
  while (queue.length) {
    const read = [...(evaluation.deps.get(queue.pop()) ?? [])]
    const writers = read.flatMap(([name, w]) => (shared(name) ? [] : [...w]))
    for (const writer of writers.filter(
      (w) => w !== table.node && !closure.has(w),
    )) {
      closure.add(writer)
      queue.push(writer)
    }
  }
  if (!closure.size) return null
  // A string result decodes an encoding: its decode made a string from character codes.
  if (
    run.kind === 'strings' &&
    ![table.node, ...closure].some((unit) => evaluation.fromCodes.has(unit))
  )
    return null
  // The units of the run whose writes only the decode reads: each name a unit writes is a
  // variable of `fn` read, and read only inside the decode or the unit itself, so removing the
  // decode leaves it unread (a key's start value the loop overwrote before any read).
  const inside = (unit) => (p) =>
    !!p.find(
      (q) => q.node === unit || q.node === table.node || closure.has(q.node),
    )
  const orphaned = (unit) => {
    const names = [...writesOf(unit)]
    return (
      names.length > 0 &&
      names.every((name) => {
        const binding = fn.scope.getOwnBinding(name)
        if (
          !isFunctionVariable(binding) ||
          name === table.name ||
          constants.has(name)
        )
          return false
        const reads = binding.referencePaths
        return reads.some(inside(null)) && reads.every(inside(unit))
      })
    )
  }
  for (let grew = true; grew; ) {
    grew = false
    for (const unit of run.done) {
      if (unit === table.node || closure.has(unit) || !orphaned(unit)) continue
      closure.add(unit)
      grew = true
    }
  }
  return { closure, shared }
}

// Whether removing the decode `closure` of `table` and writing the table's unit as its one write
// changes nothing another unit or code after the run reads: each value a closure unit or the
// table's unit wrote is read only in the closure or by the table's unit, except a read of the
// table's name after its write of what a unit up to the write wrote (the table's value, which its
// write keeps whoever filled the array); each name they write is a variable of `fn`, and one other
// than the table whose last value they wrote is read nowhere outside the run (the table's last
// value is the one its write keeps).
function provedDead(run, table, { closure, shared }) {
  const { fn, evaluation } = run
  if (closure.has(table.node)) return false
  const decode = new Set([...closure, table.node])
  // The units the run ran before the table's write; each runs once, in this order.
  const before = new Set()
  for (const unit of run.done) {
    if (unit === table.node) break
    before.add(unit)
  }
  for (const unit of decode) {
    const seen = [...(evaluation.seen.get(unit) ?? [])]
    const filled = unit === table.node || before.has(unit)
    const readers = seen
      .filter(([name]) => !shared(name))
      .flatMap(([name, r]) =>
        filled && name === table.name
          ? [...r].filter((reader) => before.has(reader))
          : [...r],
      )
    if (readers.some((r) => !decode.has(r))) return false
    for (const name of writesOf(unit)) {
      const binding = fn.scope.getOwnBinding(name)
      if (!isFunctionVariable(binding)) return false
      if (name === table.name) continue
      const read = binding.referencePaths.some((p) => run.outside(p))
      if (read && decode.has(evaluation.writer.get(name))) return false
    }
  }
  return true
}

/**
 * Each statement of `statements` (the nodes of one statement list of `fn`), evaluated in order
 * over the names `known` gives (each `{ name, value, from }`, known from the statement at index
 * `from` on); a statement the evaluation refuses ends the run, and the next starts after it.
 * `results` is the kind of result (`resultsOf`): `tables` or `strings`. Returns the decodes
 * found, each `{ name, node, value, closure }` (the result's name, its writing unit, its value,
 * the units to remove), and how many were refused.
 */
export function findDecodes(fn, statements, { known, results }) {
  const constants = new Map(known.map((k) => [k.name, k.value]))
  const names = new Map()
  const found = []
  let refused = 0
  let run = new Run(fn, names, results)
  const close = () => {
    for (const result of run.candidates) {
      const decode = decodeOf(run, result, constants)
      if (!decode) continue
      if (provedDead(run, result, decode))
        found.push({ ...result, closure: decode.closure })
      else refused++
    }
  }
  statements.forEach((statement, at) => {
    for (const k of known) if (k.from === at) names.set(k.name, k.value)
    if (run.run(statement)) return
    close()
    run = new Run(fn, names, results)
  })
  close()
  return { found, refused }
}

// The tables of the outer function `fn`: its body's decodes whose result is an array of strings,
// over its constants, each known from the statement after its write.
export function findTables(fn) {
  const known = [...constantsOf(fn)].map(([name, c]) => ({
    name,
    value: c.value,
    from: c.at + 1,
  }))
  const { found, refused } = findDecodes(fn, fn.node.body.body, {
    known,
    results: 'tables',
  })
  return { tables: found, refused }
}

// Writes the table's value as its array literal.
function writeTable(table) {
  const literal = t.arrayExpression(table.value.map((v) => t.stringLiteral(v)))
  if (t.isVariableDeclarator(table.node)) table.node.init = literal
  else table.node.right = literal
}

// Removes the units `gone` from `fn`, at any depth: statements, a `var`'s declarators, a
// statement's expression or its sequence's items, and the items but the last of any other
// sequence; a statement left empty goes whole, a sequence left with one item becomes that item.
// Then crawls the program's scope.
export function removeUnits(fn, gone) {
  fn.traverse({
    Statement(path) {
      if (gone.has(path.node)) path.remove()
    },
    SequenceExpression(path) {
      if (path.parentPath.isExpressionStatement()) return
      const items = path.node.expressions
      const kept = items.filter(
        (e, i) => i === items.length - 1 || !gone.has(e),
      )
      if (kept.length === items.length) return
      if (kept.length === 1) path.replaceWith(kept[0])
      else path.node.expressions = kept
    },
    ExpressionStatement(path) {
      const expression = path.node.expression
      if (gone.has(expression)) return path.remove()
      if (!t.isSequenceExpression(expression)) return
      const kept = expression.expressions.filter((e) => !gone.has(e))
      if (!kept.length) path.remove()
      else if (kept.length === 1) path.node.expression = kept[0]
      else expression.expressions = kept
    },
    VariableDeclaration(path) {
      const kept = path.node.declarations.filter((d) => !gone.has(d))
      if (kept.length === path.node.declarations.length) return
      if (kept.length) path.node.declarations = kept
      else path.remove()
    },
  })
  fn.scope.getProgramParent().crawl()
}

// Drops the declarators without value of `names`, variables of `fn` nothing uses any longer;
// first crawls the program's scope unless `crawl` is false (the caller just did).
export function dropDeclarators(fn, names, { crawl = true } = {}) {
  if (crawl) fn.scope.getProgramParent().crawl()
  for (const name of names) {
    const binding = fn.scope.getOwnBinding(name)
    if (
      !binding ||
      binding.referencePaths.length ||
      binding.constantViolations.length
    )
      continue
    if (binding.path.isVariableDeclarator() && !binding.path.node.init)
      binding.path.remove()
  }
}

// Decodes the tables of the outer function `fn`; returns the tables written and the count refused.
function decodeTables(fn) {
  const { tables, refused } = findTables(fn)
  if (!tables.length) return { written: tables, refused }
  const gone = new Set()
  const names = new Set()
  for (const table of tables) {
    writeTable(table)
    for (const unit of table.closure) {
      gone.add(unit)
      for (const name of identifierNames(unit)) names.add(name)
    }
  }
  removeUnits(fn, gone)
  dropDeclarators(fn, names)
  return { written: tables, refused }
}

/**
 * Decodes, in place, the string tables of each outer function of `ast` with no `with` or direct
 * `eval`, and folds their reads where proved; `captures` are the built-in capture recovery's
 * (`recoverBuiltinCaptures`), naming the bound `call` and `bind`. Returns the census: the tables
 * decoded and refused, the getter calls folded and kept, the literal-index reads folded and kept.
 */
export function decodeStringTables(ast, captures = []) {
  const census = {
    tables: { decoded: 0, refused: 0 },
    getters: { folded: 0, kept: 0 },
    reads: { folded: 0, kept: 0 },
  }
  for (const fn of outerFunctions(ast)) {
    if (!t.isBlockStatement(fn.node.body) || dynamicScope(fn.node)) continue
    const { written, refused } = decodeTables(fn)
    census.tables.decoded += written.length
    census.tables.refused += refused
    if (!written.length) continue
    const { getters, reads } = foldTableReads(fn, written, captures)
    census.getters.folded += getters.folded
    census.getters.kept += getters.kept
    census.reads.folded += reads.folded
    census.reads.kept += reads.kept
  }
  return census
}
