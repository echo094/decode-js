import * as t from '@babel/types'
import {
  declaresName,
  dynamicScope,
  hostOccurrences,
} from './host-names/host-names.js'
import { isDeclaration, isWrite } from './host-names/writes.js'

// Numbers written as `p("<digits>", radix)`, where `p` is a `var` that holds the global
// `parseInt`: each such call becomes the number it returns. The binding is proved to hold
// `parseInt` at every call (set by the first statement its owner runs, never written again), and
// the number is computed by the decoder from the two literals; nothing of the program runs.

// What a declarator before the alias may initialize with: nothing that runs program code.
const inert = (node) =>
  !node ||
  t.isLiteral(node) ||
  t.isIdentifier(node) ||
  (t.isUnaryExpression(node, { operator: 'void' }) &&
    t.isLiteral(node.argument))

// Whether the occurrence `found` writes its binding or declares it again.
const redefines = (found) => isWrite(found) || isDeclaration(found)

// The number a call's literal arguments give, or null: `parseInt(string)` or
// `parseInt(string, number)` and a result that prints back as a number literal.
function literalValue(call) {
  const [text, radix, ...rest] = call.arguments
  if (rest.length || !t.isStringLiteral(text)) return null
  if (radix !== undefined && !t.isNumericLiteral(radix)) return null
  const value = parseInt(text.value, radix?.value)
  return Number.isFinite(value) ? value : null
}

const numberNode = (value) =>
  value < 0 || Object.is(value, -0)
    ? t.unaryExpression('-', t.numericLiteral(-value))
    : t.numericLiteral(value)

// The innermost function around the occurrence `found`, or null.
function functionAround(found) {
  for (let place = found; place; place = place.outer)
    if (t.isFunction(place.parent)) return place.parent
  return null
}

// The aliases of `parseInt`: each `var` declarator initialized with the free name, with its owner
// (the program or the function whose scope declares it) and the statement list position.
// None when the program writes or declares the free name itself: it is then not the global's.
function aliases(program) {
  const global = hostOccurrences(program, new Set(['parseInt']))
  if (global.some(redefines)) return []
  return global
    .filter(
      ({ parent, key, outer }) =>
        t.isVariableDeclarator(parent) &&
        key === 'init' &&
        t.isIdentifier(parent.id) &&
        t.isVariableDeclaration(outer.parent, { kind: 'var' }),
    )
    .map((found) => ({
      declarator: found.parent,
      declaration: found.outer.parent,
      owner: functionAround(found) ?? program,
    }))
}

// Why the alias may not hold `parseInt` at some call, or null when it is proved to.
function unproved({ declarator, declaration, owner }, program) {
  const name = declarator.id.name
  const body = t.isProgram(owner) ? owner.body : owner.body.body
  if (body?.[0] !== declaration) return 'parse-int-alias-late'
  if (
    !t.isProgram(owner) &&
    (!owner.params.every((param) => t.isIdentifier(param)) ||
      !declaresName(owner, name))
  )
    return 'parse-int-alias-late'
  const before = declaration.declarations.indexOf(declarator)
  if (!declaration.declarations.slice(0, before).every((d) => inert(d.init)))
    return 'parse-int-alias-late'
  if (dynamicScope(program)) return 'parse-int-hidden-write'
  const others = hostOccurrences(owner, new Set([name])).filter(
    ({ node }) => node !== declarator.id,
  )
  if (others.some(redefines)) return 'parse-int-alias-written'
  return null
}

/**
 * The calls through a proved `parseInt` alias, as `{ sites, kept, refusals }`: `sites` the calls
 * whose literal arguments give a number, each `{ call, parent, key, index, value }` (`parent[key]`,
 * at `index` when it is a list, is the call); `kept` the calls through a proved alias left as they
 * are; `refusals` each unproved alias as `{ code, name, line }`.
 */
export function parseIntLiterals(ast) {
  const program = ast.program ?? ast
  const sites = []
  const refusals = []
  let kept = 0
  for (const alias of aliases(program)) {
    const name = alias.declarator.id.name
    const code = unproved(alias, program)
    if (code) {
      refusals.push({
        code,
        name,
        line: alias.declarator.loc?.start.line ?? null,
      })
      continue
    }
    for (const { parent, key, outer } of hostOccurrences(
      alias.owner,
      new Set([name]),
    )) {
      if (!t.isCallExpression(parent) || key !== 'callee') continue
      const value = literalValue(parent)
      if (value === null) {
        kept++
        continue
      }
      const holder = outer.parent[outer.key]
      sites.push({
        call: parent,
        parent: outer.parent,
        key: outer.key,
        index: Array.isArray(holder) ? holder.indexOf(parent) : null,
        value,
      })
    }
  }
  return { sites, kept, refusals }
}

/**
 * Replaces each call `parseIntLiterals` finds with its number, in place. Returns `{ folded, kept,
 * refusals }`.
 */
export function foldParseIntLiterals(ast) {
  const { sites, kept, refusals } = parseIntLiterals(ast)
  for (const { parent, key, index, value } of sites) {
    if (index === null) parent[key] = numberNode(value)
    else parent[key][index] = numberNode(value)
  }
  return { folded: sites.length, kept, refusals }
}
