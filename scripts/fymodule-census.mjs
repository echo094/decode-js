// The fymodule frontend's measure over one input: what the flattening left that the frontend
// tells apart, before and after decoding, with the decoded size beside the input's. Static: the input
// is parsed and decoded, never run.
//   node scripts/fymodule-census.mjs <input.js> [--out <decoded.js>]
// Axes, each read from a fresh parse by the frontend's own matchers: flattened loops (a dispatcher
// loop of a header and a switch, `isDispatcherLoop`), wrappers (`wrapperStatements`), numbers
// written through a `parseInt` alias (`parseIntLiterals`), the bytecode islands and their bytecode
// words (`findIslands`), the islands the island reads take whole and those they refuse by code
// (`readIsland`), the checks of a name on the global object written flat or nested (an `if`
// testing `"<name>" in <object>`, its body the miss ending in the `ReferenceError` throw, or the
// throw after it with the code that runs on inside it), the `let` declarators (the island
// programs' register temporaries: the target declares none), the reads of a `let` in its own
// function no write reaches, the
// merged functions (`countMergedFunctions`), the literal slot mentions (`A[<number>]`
// of a name declared with an array literal: the slot arrays left), the loops that decode a string
// in place (`decodeLoops`), the `+` of two string literals (`literalJoins`: a string split the
// fold did not join), the literal-index reads of a string array an outer function writes once
// only read by member (`tableReads`: a read the tables' fold could still write as its string), the
// non-empty string arrays an outer function writes once and nothing mentions (`unreadTables`: a
// table whose readers all went), the arrays an outer function writes once and then only writes
// elements of or drops their reads (`writtenOnlyArrays`: a recipe array whose readers all went),
// the names written once by a literal's split and read only by literal index (`splitLists`),
// the copies the host fold takes (`countCopies`: a copy whose reads
// could still be written as its source), the bare reads of a function's `var` (`bareReads`), the
// whole expression statements that are a `&&`, `||` or `?:` (`packedBranches`: a branch written as
// an operator), the member keys reading a name written once a string (`stringNameKeys`: a property
// name hidden behind a name), the other reads of such a name, by its string (`stringNameReads`: a
// built-in name, `builtin`, or a name read once, `once`, is a string hidden behind a name; a
// string of the program's own read in several places, `shared`, the variable its source most
// likely had), the member keys written as a string literal that is an identifier (`bracketKeys`:
// `x["slice"]` for `x.slice`), and compact size (Babel `compact`).
// The decode's census adds the loops lowered, switched to one level and refused by code, the
// wrappers refused by code, the `parseInt` calls kept and the aliases refused, the islands decoded
// and refused by code, the register writes folded and the compiler add-ons rewritten, the island
// programs written in place of their calls and those kept as calls, their bindings renamed out of
// the backend's namespace (`islandNames`), the slot program written or its refusal with its flag
// folds, hoisted declarations and slot marks (`slotProgram`), the variables split into webs and the
// names made, the host temporaries' writes and copies folded, the built-in captures recovered
// (with their reads, and the slot writes dropped and kept), the calls through the bound `call`
// written as direct calls and kept (`boundCalls`), the merged functions found, split, kept and
// refused by code, the functions written and the mentions rewritten by form, and the string tables
// decoded and refused, their getter calls and literal-index reads folded and kept, and the recipe
// arrays read and refused, their joiner calls folded and kept, their element reads folded, the
// temporaries removed, the strings decoded in place and refused, and the host temporaries' writes
// and copies folded and literals joined by the fold's second run after the strings, the member keys
// written as the string their name holds and kept (`names`), and last the unread writes removed,
// the values kept and the declarations removed, and the rounds of host folds, string-name folds and
// unread removals after them, with their counts summed, and the reads of a function's text
// written as the input's text and kept (`functionSources`), the member keys written as the property
// they name (`memberNames`), and the bindings left in the backend's
// `__recovered_` namespace that the slot program did not write (`backendBindings`, read on the
// decode's tree by the slot program's marks, which the printed output does not carry), and the
// unread parameters of the split functions left (`unreadParameters`, read there by the split's mark).
import fs from 'node:fs'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import _traverse from '@babel/traverse'
import * as t from '@babel/types'
import { decodeFymodule } from '../src/vm/fymodule/decode.js'
import { builtinName } from '../src/vm/fymodule/builtin-names.js'
import { isDispatcherLoop } from '../src/vm/fymodule/dispatcher/dispatcher.js'
import { findIslands } from '../src/vm/fymodule/islands/find-islands.js'
import { readPrelude } from '../src/vm/fymodule/islands/prelude.js'
import { readIsland } from '../src/vm/fymodule/islands/read-island.js'
import { countCopies } from '../src/vm/fymodule/fold-copies.js'
import { countMergedFunctions } from '../src/vm/fymodule/merged-functions.js'
import { STRING } from '../src/vm/fymodule/string-evaluator.js'
import {
  constantsOf,
  findTables,
  outerFunctions,
} from '../src/vm/fymodule/string-tables.js'
import { parseIntLiterals } from '../src/vm/fymodule/parse-int-literals.js'
import { memberRead } from '../src/vm/fymodule/table-reads.js'
import { bareReads } from '../src/vm/fymodule/unread-writes.js'
import { wrapperStatements } from '../src/vm/fymodule/wrappers.js'

const [input, flag, out] = process.argv.slice(2)
if (!input || (flag && (flag !== '--out' || !out))) {
  console.error(
    'usage: node scripts/fymodule-census.mjs <input.js> [--out <decoded.js>]',
  )
  process.exit(2)
}

function axes(source) {
  const ast = parse(source, { sourceType: 'script' })
  let loops = 0
  t.traverseFast(ast, (node) => {
    if (isDispatcherLoop(node)) loops++
  })
  return {
    flattenedLoops: loops,
    wrappers: wrapperStatements(ast).length,
    parseIntLiterals: parseIntLiterals(ast).sites.length,
    ...islandAxes(findIslands(ast)),
    globalChecks: globalChecks(ast),
    letBindings: letBindings(ast),
    unwrittenReads: unwrittenReads(ast),
    mergedFunctions: countMergedFunctions(ast),
    slotMentions: slotMentions(ast),
    decodeLoops: decodeLoops(ast),
    literalJoins: literalJoins(ast),
    tableReads: tableReads(ast),
    unreadTables: unreadTables(ast),
    writtenOnlyArrays: writtenOnlyArrays(ast),
    splitLists: splitLists(ast),
    copies: countCopies(ast),
    bareReads: countBareReads(ast),
    packedBranches: packedBranches(ast),
    stringNameKeys: stringNameKeys(ast),
    bracketKeys: bracketKeys(ast),
    stringNameReads: stringNameReads(ast),
    compactBytes: Buffer.byteLength(generate(ast, { compact: true }).code),
  }
}

// The whole expression statements that are a `&&`, `||` or `?:`: a branch written as an operator.
function packedBranches(ast) {
  let count = 0
  t.traverseFast(ast, (node) => {
    if (
      t.isExpressionStatement(node) &&
      (t.isLogicalExpression(node.expression) ||
        t.isConditionalExpression(node.expression))
    )
      count++
  })
  return count
}

// The string literal a name is written once, whole (a declarator or one `=`), or null.
function oneStringWrite(binding) {
  const writes = [
    ...(binding.path.isVariableDeclarator() && binding.path.node.init
      ? [binding.path.node.init]
      : []),
    ...binding.constantViolations.map((w) =>
      w.isAssignmentExpression({ operator: '=' }) ? w.node.right : null,
    ),
  ]
  return writes.length === 1 && t.isStringLiteral(writes[0]) ? writes[0] : null
}

// Whether `path` is the key of a computed member.
const computedKey = (path) =>
  path.key === 'property' &&
  (path.parentPath.isMemberExpression() ||
    path.parentPath.isOptionalMemberExpression()) &&
  path.parentPath.node.computed

// The member keys `x[K]` that read a name written once a string literal: a property name hidden
// behind a name.
function stringNameKeys(ast) {
  const traverse = _traverse.default ?? _traverse
  let count = 0
  traverse(ast, {
    Identifier(path) {
      if (!computedKey(path)) return
      const binding = path.scope.getBinding(path.node.name)
      if (binding && oneStringWrite(binding)) count++
    },
  })
  return count
}

// The member keys written as a string literal that is an identifier: `x["slice"]` for `x.slice`.
function bracketKeys(ast) {
  let count = 0
  t.traverseFast(ast, (node) => {
    if (
      (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) &&
      node.computed &&
      t.isStringLiteral(node.property) &&
      t.isValidIdentifier(node.property.value, false)
    )
      count++
  })
  return count
}

// The other reads of a name written once a string literal, `{ builtin, once, shared }` by its
// string: a built-in name, a name read once, or a string of the program's own read in several
// places.
function stringNameReads(ast) {
  const traverse = _traverse.default ?? _traverse
  const count = { builtin: 0, once: 0, shared: 0 }
  traverse(ast, {
    Identifier(path) {
      if (computedKey(path) || !path.isReferencedIdentifier()) return
      const binding = path.scope.getBinding(path.node.name)
      const write = binding && oneStringWrite(binding)
      if (!write) return
      if (builtinName(write.value)) count.builtin++
      else if (binding.referencePaths.length === 1) count.once++
      else count.shared++
    },
  })
  return count
}

// The bare reads of a function's `var` (`bareReads`): statements that do nothing, left by the
// fold's result holders.
function countBareReads(ast) {
  const traverse = _traverse.default ?? _traverse
  let count = 0
  traverse(ast, {
    Program(path) {
      count = bareReads(path).length
      path.stop()
    },
  })
  return count
}

// The members `A[<number>]` whose `A` is a binding declared with an array literal: what the slot
// recovery leaves of the program's slot arrays.
function slotMentions(ast) {
  const traverse = _traverse.default ?? _traverse
  let count = 0
  traverse(ast, {
    MemberExpression(path) {
      const { object, property, computed } = path.node
      if (!computed || !t.isNumericLiteral(property) || !t.isIdentifier(object))
        return
      const binding = path.scope.getBinding(object.name)
      if (
        binding?.path.isVariableDeclarator() &&
        t.isArrayExpression(binding.path.node.init)
      )
        count++
    },
  })
  return count
}

// The `+` of two string literals: a string written split that no fold joined.
function literalJoins(ast) {
  let count = 0
  t.traverseFast(ast, (node) => {
    if (
      t.isBinaryExpression(node, { operator: '+' }) &&
      t.isStringLiteral(node.left) &&
      t.isStringLiteral(node.right)
    )
      count++
  })
  return count
}

// The reads `T[<integer>]` of each binding of an outer function written once, whole (a declarator
// or one `=`), with a non-empty array literal of string literals, and otherwise only read by
// member (`memberRead`, the tables' fold's own test): what the decoded tables leave that their fold
// could still write as the string. Read on the output, since a later stage can make such a read
// after the tables' fold ran.
function tableReads(ast) {
  let count = 0
  for (const outer of outerFunctions(ast))
    for (const binding of Object.values(outer.scope.bindings)) {
      const writes = [
        ...(binding.path.isVariableDeclarator() && binding.path.node.init
          ? [binding.path.node.init]
          : []),
        ...binding.constantViolations.map((w) =>
          w.isAssignmentExpression({ operator: '=' }) ? w.node.right : null,
        ),
      ]
      const [array] = writes
      if (
        writes.length !== 1 ||
        !t.isArrayExpression(array) ||
        !array.elements.length ||
        !array.elements.every((e) => t.isStringLiteral(e)) ||
        !binding.referencePaths.every(memberRead)
      )
        continue
      for (const read of binding.referencePaths) {
        const member = read.parentPath
        if (
          member.isMemberExpression() &&
          read.key === 'object' &&
          member.node.computed &&
          t.isNumericLiteral(member.node.property) &&
          Number.isInteger(member.node.property.value)
        )
          count++
      }
    }
  return count
}

// The bindings of the outer functions written once, whole (a declarator or one `=`), with a
// non-empty array literal of string literals, that nothing mentions: a table left after every
// read of it went.
function unreadTables(ast) {
  let count = 0
  for (const outer of outerFunctions(ast))
    for (const binding of Object.values(outer.scope.bindings)) {
      if (binding.referencePaths.length) continue
      const writes = [
        ...(binding.path.isVariableDeclarator() && binding.path.node.init
          ? [binding.path.node.init]
          : []),
        ...binding.constantViolations.map((w) =>
          w.isAssignmentExpression({ operator: '=' }) ? w.node.right : null,
        ),
      ]
      const [array] = writes
      if (
        writes.length === 1 &&
        t.isArrayExpression(array) &&
        array.elements.length &&
        array.elements.every((e) => t.isStringLiteral(e))
      )
        count++
    }
  return count
}

// The arrays an outer function writes once whole, as an array literal, and otherwise only by
// element writes `R[N] = v` and element reads whose value is dropped (`R[N];`), with at least one
// element write (`writtenOnlyArrays`: a recipe array whose readers all went, its writes left).
function writtenOnlyArrays(ast) {
  let count = 0
  for (const outer of outerFunctions(ast))
    for (const binding of Object.values(outer.scope.bindings)) {
      const writes = [
        ...(binding.path.isVariableDeclarator() && binding.path.node.init
          ? [binding.path.node.init]
          : []),
        ...binding.constantViolations.map((w) =>
          w.isAssignmentExpression({ operator: '=' }) ? w.node.right : null,
        ),
      ]
      if (writes.length !== 1 || !t.isArrayExpression(writes[0])) continue
      let elementWrites = 0
      const only = binding.referencePaths.every((ref) => {
        const member = ref.parentPath
        if (
          ref.key !== 'object' ||
          !member.node.computed ||
          !t.isNumericLiteral(member.node.property)
        )
          return false
        const up = member.parentPath
        if (
          up.isAssignmentExpression({ operator: '=' }) &&
          up.node.left === member.node
        ) {
          elementWrites++
          return true
        }
        return up.isExpressionStatement()
      })
      if (only && elementWrites) count++
    }
  return count
}

// The names written once by a literal's split, `"a/b".split("/")`, every mention a member read by a
// number literal (`splitLists`: names hidden behind a list's index reads).
function splitLists(ast) {
  const traverse = _traverse.default ?? _traverse
  let count = 0
  traverse(ast, {
    CallExpression(call) {
      const callee = call.node.callee
      const [separator] = call.node.arguments
      if (
        !t.isMemberExpression(callee) ||
        !t.isStringLiteral(callee.object) ||
        (callee.computed
          ? !t.isStringLiteral(callee.property, { value: 'split' })
          : !t.isIdentifier(callee.property, { name: 'split' })) ||
        call.node.arguments.length !== 1 ||
        !t.isStringLiteral(separator)
      )
        return
      const write = call.parentPath
      const id = write.isVariableDeclarator()
        ? write.node.id
        : write.isAssignmentExpression({ operator: '=' }) && write.node.left
      if (!t.isIdentifier(id)) return
      const binding = write.scope.getBinding(id.name)
      if (
        !binding ||
        binding.constantViolations.length + (binding.path.node.init ? 1 : 0) !==
          1
      )
        return
      if (
        binding.referencePaths.length &&
        binding.referencePaths.every(
          (ref) =>
            memberRead(ref) &&
            ref.parent.computed &&
            t.isNumericLiteral(ref.parent.property),
        )
      )
        count++
    },
  })
  return count
}

// The loops that decode a string in place, read apart from the stage that decodes them: each
// innermost loop of a function holding a call `<h>[<p>](…)` and reads `<s>[<c>](…)`, whose `h`,
// `p` and `c` are constants of the outer function around it, the global `String`,
// `"fromCharCode"` and `"charCodeAt"`, and each of whose `s` the loop reads as a string built
// from literals before it in its statement list (`literalInput`); outside the decode of a
// table the tables' search finds (the tables' axes read those). A loop over runtime data (a
// parameter, an array of codes, data with a literal key) is the program's own work.
function decodeLoops(ast) {
  let count = 0
  for (const outer of outerFunctions(ast)) {
    if (!t.isBlockStatement(outer.node.body)) continue
    const constants = constantsOf(outer)
    const tables = new Set()
    for (const table of findTables(outer).tables)
      for (const unit of [table.node, ...table.closure]) tables.add(unit)
    // The innermost loop of the call `path` of `<object>[<property>](…)`, the property the outer
    // constant `value` and the object `object(name, path)`; null when it is not one or lies in
    // a table's decode.
    const loopOf = (path, value, object) => {
      const callee = path.node.callee
      const own = (name) =>
        path.scope.getBinding(name) === outer.scope.getOwnBinding(name)
      if (
        !t.isMemberExpression(callee, { computed: true }) ||
        !t.isIdentifier(callee.object) ||
        !t.isIdentifier(callee.property) ||
        constants.get(callee.property.name)?.value !== value ||
        !own(callee.property.name) ||
        !object(callee.object.name, path, own)
      )
        return null
      const loop = path.findParent((p) => p.isLoop() || p.isFunction())
      if (!loop?.isLoop() || path.find((p) => tables.has(p.node))) return null
      return loop.node
    }
    const builds = new Set()
    const reads = new Map()
    outer.traverse({
      CallExpression(path) {
        const built = loopOf(
          path,
          'fromCharCode',
          (name, _, own) => constants.get(name)?.value === STRING && own(name),
        )
        if (built) builds.add(built)
        const read = loopOf(path, 'charCodeAt', () => true)
        if (!read) return
        const literal = literalInput(
          path.findParent((p) => p.isLoop()),
          path.node.callee.object.name,
        )
        reads.set(read, (reads.get(read) ?? true) && literal)
      },
    })
    count += [...builds].filter((loop) => reads.get(loop)).length
  }
  return count
}

// The units of a statement in its list's order: a `var`'s declarators, a sequence's items, or
// the statement itself.
const unitsOf = (statement) =>
  t.isVariableDeclaration(statement)
    ? statement.declarations
    : t.isExpressionStatement(statement) &&
        t.isSequenceExpression(statement.expression)
      ? statement.expression.expressions
      : [t.isExpressionStatement(statement) ? statement.expression : statement]

// Whether `node` writes `name` anywhere in it.
const writes = (node, name) => {
  let found = false
  t.traverseFast(node, (n) => {
    if (
      (t.isAssignmentExpression(n) && t.isIdentifier(n.left, { name })) ||
      (t.isUpdateExpression(n) && t.isIdentifier(n.argument, { name })) ||
      (t.isVariableDeclarator(n) && n.init && t.isIdentifier(n.id, { name }))
    )
      found = true
  })
  return found
}

// Whether the value `name` holds at the unit `at` of `units` (a statement list's units in order)
// is a string built from literals: the last unit before it writing `name` writes it whole, with
// a string literal, a `+` of such parts, or a name built so before that unit (`depth` stops a
// cycle). A unit writing it any other way, or none, is not.
function builtBefore(units, at, name, depth = 0) {
  if (depth > 100) return false
  for (let k = at - 1; k >= 0; k--) {
    const unit = units[k]
    if (!writes(unit, name)) continue
    const value =
      t.isVariableDeclarator(unit) && t.isIdentifier(unit.id, { name })
        ? unit.init
        : t.isAssignmentExpression(unit, { operator: '=' }) &&
            t.isIdentifier(unit.left, { name })
          ? unit.right
          : null
    if (!value || writes(value, name)) return false
    const built = (node) =>
      t.isStringLiteral(node) ||
      (t.isBinaryExpression(node, { operator: '+' }) &&
        built(node.left) &&
        built(node.right)) ||
      (t.isIdentifier(node) && builtBefore(units, k, node.name, depth + 1))
    return built(value)
  }
  return false
}

// Whether the loop `loop` reads `name` as a string built from literals before it, in its own
// statement list (`builtBefore`).
function literalInput(loop, name) {
  if (!Array.isArray(loop.container)) return false
  const units = []
  for (const statement of loop.container.slice(0, loop.key))
    units.push(...unitsOf(statement))
  return builtBefore(units, units.length, name)
}

// The islands and their words, and how many the island reads take whole: each island is read with
// the helpers of the program's outer function (the second function around its interpreter).
function islandAxes({ islands, refusals }) {
  const helpers = new Map()
  const unread = []
  for (const island of islands) {
    const top = island.functions[1]
    if (!helpers.has(top)) helpers.set(top, readPrelude(top))
    const read = readIsland(island, top, helpers.get(top))
    if (read.refusal) unread.push({ code: read.refusal })
  }
  return {
    islands: islands.length,
    bytecodeWords: islands.reduce(
      (sum, { fill }) => sum + fill.words.length,
      0,
    ),
    islandsRefused: byCode(refusals),
    islandsRead: islands.length - unread.length,
    islandsUnread: byCode(unread),
  }
}

// The checks of a name on the global object, as the island programs write them, in any statement
// list (a block, the program, a case once a program is written in place): flat when the `if` is a
// guard whose body is the miss alone (expression statements, then the `ReferenceError` throw),
// nested when the throw ends the list after the `if` and the code that runs on is the `if`'s body.
function globalChecks(ast) {
  const throwsUnbound = (node) =>
    t.isThrowStatement(node) &&
    t.isNewExpression(node.argument) &&
    t.isIdentifier(node.argument.callee, { name: 'ReferenceError' })
  const checks = (test) => {
    const inner = t.isUnaryExpression(test, { operator: '!' })
      ? test.argument
      : test
    return (
      t.isBinaryExpression(inner, { operator: 'in' }) &&
      t.isStringLiteral(inner.left) &&
      t.isIdentifier(inner.right)
    )
  }
  let flat = 0
  let nested = 0
  t.traverseFast(ast, (node) => {
    const list =
      t.isBlockStatement(node) || t.isProgram(node)
        ? node.body
        : t.isSwitchCase(node)
          ? node.consequent
          : null
    if (!list) return
    for (const statement of list) {
      if (!t.isIfStatement(statement) || statement.alternate) continue
      if (!checks(statement.test)) continue
      const body = t.isBlockStatement(statement.consequent)
        ? statement.consequent.body
        : [statement.consequent]
      const missOnly =
        throwsUnbound(body.at(-1)) &&
        body.every((s) => t.isExpressionStatement(s) || s === body.at(-1))
      if (missOnly) flat++
      else if (throwsUnbound(list.at(-1))) nested++
    }
  })
  return { flat, nested }
}

// The reads of a `let` that no write of it can reach: each read in the function that declares it
// standing, in that function's tree order, before every write of it (a write placed at its
// subtree's end, as it takes effect after its operands). A register read so reads `undefined`,
// which the backend writes as `void 0`, so any such read is a decode defect. A read in a nested
// function is not counted: tree order says nothing of when that function runs, and a captured
// register is read by its frame's closures after the write that runs first.
function unwrittenReads(ast) {
  const traverse = _traverse.default ?? _traverse
  const start = new Map()
  const end = new Map()
  const walk = (node) => {
    start.set(node, start.size)
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = node[key]
      for (const child of Array.isArray(value) ? value : [value])
        if (child && typeof child.type === 'string') walk(child)
    }
    end.set(node, start.size)
  }
  walk(ast)
  let count = 0
  traverse(ast, {
    VariableDeclaration(path) {
      if (path.node.kind !== 'let') return
      for (const name of Object.keys(path.getBindingIdentifiers())) {
        const binding = path.scope.getBinding(name)
        if (!binding) continue
        const writes = binding.constantViolations.map((w) => end.get(w.node))
        if (binding.path.node.init) writes.push(end.get(binding.path.node))
        const owner = binding.scope.getFunctionParent()
        for (const read of binding.referencePaths)
          if (
            read.scope.getFunctionParent() === owner &&
            !writes.some((w) => w <= start.get(read.node))
          )
            count++
      }
    },
  })
  return count
}

// The `let` declarators: the island programs' register temporaries, since the target declares
// none of its own.
function letBindings(ast) {
  let count = 0
  t.traverseFast(ast, (node) => {
    if (t.isVariableDeclaration(node, { kind: 'let' }))
      count += node.declarations.length
  })
  return count
}

// The bindings named in the backend's `__recovered_` namespace, which the backend reserves for its
// own names (a Babel scope read): an island program's binding left unrenamed, or a region's.
const byCode = (refusals) =>
  Object.fromEntries(
    Object.entries(
      refusals.reduce(
        (counts, { code }) => ({ ...counts, [code]: (counts[code] ?? 0) + 1 }),
        {},
      ),
    ).sort(([, a], [, b]) => b - a),
  )

const source = fs.readFileSync(input, 'utf8')
const { code, census } = decodeFymodule(source)
if (out) fs.writeFileSync(out, code)
console.log(
  JSON.stringify(
    {
      before: axes(source),
      after: axes(code),
      literals: {
        folded: census.literals.folded,
        kept: census.literals.kept,
        refused: byCode(census.literals.refusals),
      },
      loops: {
        lowered: census.loops.lowered.length,
        switched: census.loops.switched.length,
        refused: byCode(census.loops.refusals),
      },
      wrappers: {
        inlined: census.wrappers.inlined,
        refused: byCode(census.wrappers.refusals),
      },
      islands: {
        decoded: census.islands.decoded.length,
        refused: byCode(census.islands.refusals),
      },
      registers: {
        folded: census.registers.folded,
        addons: census.registers.addons,
      },
      programs: census.programs,
      islandNames: census.islandNames,
      slotProgram: census.slotProgram,
      webs: {
        variables: census.webs.variables,
        made: census.webs.webs,
        refused: byCode(census.webs.refusals),
      },
      temporaries: census.temporaries,
      builtins: census.builtins,
      boundCalls: census.boundCalls,
      merged: {
        found: census.merged.found,
        split: census.merged.split,
        kept: census.merged.kept,
        refused: byCode(census.merged.refusals),
        written: census.merged.written,
        mentions: census.merged.mentions,
      },
      strings: census.strings,
      recipes: census.recipes,
      inline: census.inline,
      afterStrings: census.afterStrings,
      names: census.names,
      unread: census.unread,
      afterUnread: census.afterUnread,
      functionSources: census.functionSources,
      memberNames: census.memberNames,
      backendBindings: census.backendBindings,
      unreadParameters: census.unreadParameters,
    },
    null,
    2,
  ),
)
