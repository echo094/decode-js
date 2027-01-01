import traverse from '@babel/traverse'
import * as t from '@babel/types'

// The constant pool and the function table of a file that codes its strings, and that may declare both
// tables under names nothing reads while the interpreter reads them under names nothing declares. Such a
// file cannot run as it is; what it was made to run is certain only when each name fits one table.

const isNumberList = (node) =>
  t.isArrayExpression(node) && node.elements.every((n) => t.isNumericLiteral(n))

const isCallOn = (node, object, method) =>
  t.isCallExpression(node) &&
  t.isMemberExpression(node.callee, { computed: false }) &&
  t.isIdentifier(node.callee.object, { name: object }) &&
  t.isIdentifier(node.callee.property, { name: method })

// `function (v) { return Array.isArray(v) ? String.fromCodePoint.apply(String, v) : v }`.
function joinsCodePoints(fn) {
  if (!t.isFunctionExpression(fn) || fn.params.length !== 1) return false
  const { name } = fn.params[0]
  const value = fn.body.body.length === 1 && fn.body.body[0].argument
  if (!t.isConditionalExpression(value)) return false
  const { test, consequent, alternate } = value
  const isValue = (node) => t.isIdentifier(node, { name })
  return (
    isCallOn(test, 'Array', 'isArray') &&
    isValue(test.arguments[0]) &&
    t.isCallExpression(consequent) &&
    t.isMemberExpression(consequent.callee, { computed: false }) &&
    t.isIdentifier(consequent.callee.property, { name: 'apply' }) &&
    t.matchesPattern(consequent.callee.object, 'String.fromCodePoint') &&
    isValue(consequent.arguments[1]) &&
    isValue(alternate)
  )
}

// The list `coded.map(...)` gives, each array of code points as its string; null for another call.
function decodedList(init, scope) {
  const coded = t.isCallExpression(init) && init.callee.object
  if (!t.isIdentifier(coded) || !isCallOn(init, coded.name, 'map')) return null
  const binding = scope.getBinding(coded.name)
  const list = binding?.constant && binding.path.node.init
  if (!t.isArrayExpression(list) || !joinsCodePoints(init.arguments[0]))
    return null
  const elements = list.elements.map((node) => {
    if (!t.isArrayExpression(node)) return node
    if (!isNumberList(node)) return null
    const points = node.elements.map(({ value }) => value)
    return t.stringLiteral(String.fromCodePoint(...points))
  })
  return { list: t.arrayExpression(elements), from: binding.path.parent }
}

// Per undeclared name, the member reads made of it, or null once it is used in another way.
function undeclaredReads(program) {
  const reads = new Map()
  program.traverse({
    ReferencedIdentifier({ node, key, parent, scope }) {
      if (scope.hasBinding(node.name, true)) return
      const isRead = key === 'object' && t.isMemberExpression(parent)
      const known = reads.has(node.name) ? reads.get(node.name) : []
      reads.set(node.name, isRead && known ? [...known, parent] : null)
    },
  })
  return [...reads].filter(([, members]) => members)
}

// The names read by computed keys alone, and those a key of the table is read from.
const readsList = ([, members]) => members.every(({ computed }) => computed)
const readsTable = (table) => {
  const keys = table.properties.map(({ key }) => key?.value ?? key?.name)
  return ([, members]) =>
    members.some(
      ({ computed, property }) => !computed && keys.includes(property.name),
    )
}

// The names the two tables are read under, `{ table, pool }`; null when they do not pair up in one way.
function namesFor(program, table) {
  const isTable = readsTable(table)
  const names = undeclaredReads(program)
  const tables = names.filter(isTable)
  const pools = names.filter((entry) => readsList(entry) && !isTable(entry))
  if (tables.length !== 1 || pools.length !== 1) return null
  return { table: tables[0][0], pool: pools[0][0] }
}

/**
 * Writes the coded pool as a literal, and declares the two tables under the names the interpreter reads
 * where they are not. A file whose names and tables do not pair up in one way keeps its own.
 */
export function restoreTables(ast) {
  // One declaration for each variable: a minifier merges them.
  ast.program.body = ast.program.body.flatMap((node) =>
    t.isVariableDeclaration(node)
      ? node.declarations.map((one) => t.variableDeclaration(node.kind, [one]))
      : [node],
  )
  traverse.cache.clear()
  let program
  traverse(ast, {
    Program(path) {
      program = path
      path.stop()
    },
  })
  const declared = ast.program.body.filter(
    (node) =>
      t.isVariableDeclaration(node) &&
      node.declarations.length === 1 &&
      node.declarations[0].init,
  )
  const initOf = (node) => node.declarations[0].init
  const isUnread = (node) => {
    const binding = program.scope.getBinding(node.declarations[0].id.name)
    return binding.constant && !binding.referenced
  }
  const lists = declared.flatMap((node) => {
    const decoded = decodedList(initOf(node), program.scope)
    return decoded ? [{ node, ...decoded }] : []
  })
  if (lists.length !== 1) return
  const [{ node: pool, list, from }] = lists
  const tables = declared.filter(
    (node) => t.isObjectExpression(initOf(node)) && isUnread(node),
  )
  if (tables.length === 1 && isUnread(pool)) {
    const names = namesFor(program, initOf(tables[0]))
    if (!names) return
    tables[0].declarations[0].id = t.identifier(names.table)
    pool.declarations[0].id = t.identifier(names.pool)
  }
  pool.declarations[0].init = list
  // The coded list is used up, and a string nothing reads is the encoder's mark.
  const isMark = (node) =>
    declared.includes(node) && t.isStringLiteral(initOf(node)) && isUnread(node)
  ast.program.body = ast.program.body.filter(
    (node) => node !== from && !isMark(node),
  )
}
