import * as t from '@babel/types'
import { quietPrefix } from './getter-order.js'
import { Recipe } from './recipe-calls.js'
import {
  chainWrites,
  recipeArrays,
  writesOf,
  writtenValue,
} from './recipe-entries.js'
import { memberRead } from './table-reads.js'
import {
  bodyStatement,
  constantsOf,
  dropDeclarators,
  outerFunctions,
  removeUnits,
} from './string-tables.js'
import { dynamicScope } from './host-names/host-names.js'

// After the string tables: the outer function's string recipes, each string an entry of a recipe
// array, a list of fragments and indices of other entries, that a joiner function joins. Each
// joiner call whose arguments and entries are proved (`recipe-calls.js`, `recipe-entries.js`)
// becomes the string it returns, and so does each read of an entry's element giving a string;
// the names their chains went through that nothing reads any more go. The array's writes stay:
// its joiners still read it.

// Whether the write `p` is a unit whose value goes nowhere: a declarator of a block's `var`, a
// statement's expression, an item of a statement's sequence, or an item but the last of any other
// sequence (on a logical's right side, in a conditional's arm, in a `return`).
function isUnit(p) {
  if (p.isVariableDeclarator())
    return p.parentPath.listKey === 'body' && p.parentPath.node.kind === 'var'
  const parent = p.parentPath
  if (parent.isExpressionStatement()) return true
  if (!parent.isSequenceExpression()) return false
  return (
    parent.parentPath.isExpressionStatement() ||
    p.key < parent.node.expressions.length - 1
  )
}

// Removes, round after round, the names in `used` (`{ scope, name }`) nothing reads, each written
// once by a unit whose value writes names only by `chainWrites`' assignments: a unit with none
// goes, an assignment with some becomes them (`r = (e = R[N])[0]` becomes `e = R[N]`), each then a
// unit of its own; returns how many names went.
function removeTemporaries(fn, used) {
  let removed = 0
  for (let round = true; round; ) {
    const gone = new Set()
    const reduced = []
    for (const { scope, name } of used) {
      const binding = scope.getOwnBinding(name)
      if (!binding || binding.referencePaths.length) continue
      const writes = writesOf(binding)
      if (writes.length !== 1 || !isUnit(writes[0])) continue
      const kept = chainWrites(writtenValue(writes[0]).node)
      if (kept?.length === 0) gone.add(writes[0].node)
      else if (kept && writes[0].isAssignmentExpression())
        reduced.push({ write: writes[0], kept })
    }
    round = gone.size + reduced.length > 0
    removed += gone.size + reduced.length
    for (const { write, kept } of reduced)
      write.replaceWith(
        kept.length === 1 ? kept[0] : t.sequenceExpression(kept),
      )
    if (round) removeUnits(fn, gone)
  }
  const names = used.filter((u) => u.scope === fn.scope).map((u) => u.name)
  dropDeclarators(fn, names)
  for (const { scope, name } of used) {
    const binding = scope.getOwnBinding(name)
    if (
      binding &&
      !binding.referencePaths.length &&
      !binding.constantViolations.length &&
      binding.path.isVariableDeclarator() &&
      !binding.path.node.init
    )
      binding.path.remove()
  }
  return removed
}

// The model of the recipe array `recipe` of `fn`, or null where its entries are not proved.
function readRecipe(fn, recipe, captures) {
  const { binding } = recipe
  const proof = quietPrefix(fn, [binding], captures, new Set([binding]))
  const whole = bodyStatement(fn, recipe.whole)
  if (!whole || whole.key >= proof.clear) return null
  const model = new Recipe(fn, recipe, proof, captures, constantsOf(fn))
  return model.confineEntries() ? model : null
}

// The folds of `model`'s joiner calls: `{ folds, kept, joinerNodes }`, each fold `{ path, fold,
// counted, kind }`. The joiners are the candidates a call of which folds, `joinerNodes` their
// functions; a call inside one is part of its join, not counted. `kept` counts the calls of
// joiners that do not fold.
function callFolds(model) {
  const decided = model
    .sites()
    .map((site) => ({ site, fold: model.decide(site) }))
  const joiners = new Set(
    decided.filter(({ fold }) => fold).map(({ site }) => site.joiner),
  )
  const joinerNodes = new Set([...joiners].map((j) => j.path.node))
  const folds = []
  let kept = 0
  for (const { site, fold } of decided) {
    if (!joiners.has(site.joiner)) continue
    const counted = !site.within.some((node) => joinerNodes.has(node))
    if (fold) folds.push({ path: site.form.call, fold, counted, kind: 'calls' })
    else if (counted) kept++
  }
  return { folds, kept, joinerNodes }
}

// The folds of the element reads of `model`'s entries in `fn`, as `callFolds`'. A read inside a
// joiner reads its parameters.
function readFolds(fn, model, joinerNodes) {
  const folds = []
  fn.traverse({
    MemberExpression(path) {
      if (!path.node.computed || !memberRead(path.get('object'))) return
      if (path.getAncestry().some((p) => joinerNodes.has(p.node))) return
      const fold = model.decideRead(path)
      if (fold) folds.push({ path, fold, counted: true, kind: 'reads' })
    },
  })
  return folds
}

// Writes each fold's string in its place, the writes it reads through kept before it; a fold
// inside another goes with it. Returns the folds written.
function writeFolds(folds) {
  const folding = new Set(folds.map(({ path }) => path.node))
  const outermost = folds.filter(
    ({ path }) =>
      !path
        .getAncestry()
        .slice(1)
        .some((p) => folding.has(p.node)),
  )
  for (const { path, fold } of outermost) {
    const string = t.stringLiteral(fold.value)
    path.replaceWith(
      fold.writes?.length
        ? t.sequenceExpression([...fold.writes, string])
        : string,
    )
  }
  return outermost
}

// Folds the joiner calls and element reads of the recipe array `recipe` of `fn`, then removes the
// temporaries nothing reads. Returns null where the recipe is refused, else `{ array, pushes,
// written, kept, removed }`: the array's declared name, its entries' push calls, the folds
// written, and how many joiner calls were kept and temporaries removed.
function decodeRecipe(fn, recipe, captures) {
  const model = readRecipe(fn, recipe, captures)
  if (!model) return null
  const pushes = model.entryPushes().map((push) => push.node)
  const { folds, kept, joinerNodes } = callFolds(model)
  const written = writeFolds([...folds, ...readFolds(fn, model, joinerNodes)])
  let removed = 0
  if (written.length) {
    const used = new Set(written.flatMap(({ fold }) => [...fold.used]))
    fn.scope.getProgramParent().crawl()
    removed = removeTemporaries(
      fn,
      [...used].map((b) => ({ scope: b.scope, name: b.identifier.name })),
    )
  }
  return { array: recipe.binding.identifier, pushes, written, kept, removed }
}

// The recipe arrays of `fn`, each found afresh when it is reached: decoding the one before may have
// changed the tree.
function* recipesInTurn(fn) {
  fn.scope.getProgramParent().crawl()
  const find = () => recipeArrays(fn)
  for (const name of find().map((r) => r.binding.identifier.name)) {
    const recipe = find().find((r) => r.binding.identifier.name === name)
    if (recipe) yield recipe
  }
}

/**
 * Folds, in place, the string recipes of each outer function of `ast` with no `with` or direct
 * `eval`; `captures` are the built-in capture recovery's, naming the bound `call` and `bind`.
 * Returns `{ census, proved }`. The census: recipe arrays read and refused, joiner calls folded and
 * kept (of joiners with a folded call, outside the joiners), element reads folded and temporaries
 * removed. `proved`: `arrays`, the declared names (identifier nodes) of the arrays read, each an
 * array its outer function made, whose element writes by a literal index run nothing; `pushes`,
 * the push calls of their known entries (call nodes), each running nothing but a change to its
 * fresh array; `reads`, the element reads `R[N]` (member nodes, `N` a literal) a fold's chain read
 * as a proved entry, each of an array its outer function made, reading an element written before
 * it, and so running nothing.
 */
export function decodeStringRecipes(ast, captures = []) {
  const results = []
  for (const fn of outerFunctions(ast)) {
    if (!t.isBlockStatement(fn.node.body) || dynamicScope(fn.node)) continue
    for (const recipe of recipesInTurn(fn))
      results.push(decodeRecipe(fn, recipe, captures))
  }
  const read = results.filter(Boolean)
  const written = read.flatMap((result) => result.written)
  const folded = (kind) =>
    written.filter((fold) => fold.counted && fold.kind === kind).length
  const sum = (key) => read.reduce((total, result) => total + result[key], 0)
  return {
    census: {
      arrays: { read: read.length, refused: results.length - read.length },
      calls: { folded: folded('calls'), kept: sum('kept') },
      reads: { folded: folded('reads') },
      temporaries: { removed: sum('removed') },
    },
    proved: {
      arrays: new Set(read.map(({ array }) => array)),
      pushes: new Set(read.flatMap(({ pushes }) => pushes)),
      reads: new Set(written.flatMap(({ fold }) => [...fold.reads])),
    },
  }
}
