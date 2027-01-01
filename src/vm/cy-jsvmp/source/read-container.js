import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'

// The encoded program's data as values: the constant pool and the functions the entry reaches.

const unread = (message) => decline('unread-container', message)

// A literal's value, with the spellings a minifier gives to true, false and undefined.
function literalValue(node) {
  if (t.isNullLiteral(node)) return null
  if (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node)
  )
    return node.value
  if (t.isUnaryExpression(node) && t.isNumericLiteral(node.argument)) {
    const { value } = node.argument
    if (node.operator === '-') return -value
    if (node.operator === '!') return !value
    if (node.operator === 'void') return undefined
  }
  return unread(`A ${node?.type ?? 'hole'} stands where a literal is expected`)
}

function objectEntries(node) {
  return node.properties.map((property) => {
    if (!t.isObjectProperty(property) || property.computed)
      return unread('The function table holds something other than properties')
    const { key, value } = property
    return [t.isIdentifier(key) ? key.name : String(key.value), value]
  })
}

function readCode(node) {
  const code = node.elements.map(literalValue)
  if (!code.every(Number.isSafeInteger))
    unread('A code array holds something other than integers')
  return code
}

// The code of each function that has none of its own, by key: the shared array from where the function
// starts to where the next one does.
function readShared(table, codeKey, shared) {
  const starts = []
  for (const [key, node] of table) {
    if (!t.isObjectExpression(node)) continue
    const fields = new Map(objectEntries(node))
    if (!fields.has(codeKey) && fields.has(shared?.startKey))
      starts.push({ key, start: literalValue(fields.get(shared.startKey)) })
  }
  if (starts.length === 0) return new Map()
  const code = readCode(shared.code)
  starts.sort((a, b) => a.start - b.start)
  return new Map(
    starts.map(({ key, start }, index) => {
      const end = starts[index + 1]?.start ?? code.length
      if (!Number.isSafeInteger(start) || start < 0 || start >= end)
        unread(`Function ${key} starts at no place of the shared code`)
      return [key, code.slice(start, end)]
    }),
  )
}

// One table entry: its code, and its names, each with the key of the nested function it holds or
// null. The names are the entry's one object.
function readFunction(key, node, { codeKey, keys, sharedCode }) {
  if (!t.isObjectExpression(node)) unread(`Function ${key} is not an object`)
  const fields = objectEntries(node)
  const code = fields.find(([name]) => name === codeKey)?.[1]
  const objects = fields.filter(([, value]) => t.isObjectExpression(value))
  const shared = !code && sharedCode.has(key)
  if ((!shared && !t.isArrayExpression(code)) || objects.length !== 1)
    unread(`Function ${key} has another shape`)
  const names = objectEntries(objects[0][1]).map(([name, value]) => {
    const held = literalValue(value)
    if (held !== null && !keys.has(held))
      unread(`${name} of function ${key} names no function`)
    return { name, closure: held }
  })
  const own = shared ? sharedCode.get(key) : readCode(code)
  return { key, parent: null, shared, names, code: own }
}

// A function in the shared array that another one there creates lies inside the other's code, with nothing
// to say where it ends. One the program does not reach may be such a function.
function checkShared(sharedCode, functions) {
  for (const key of sharedCode.keys()) {
    if (!functions.has(key))
      decline('shared-code', `Shared function ${key} is not created`)
    let { parent } = functions.get(key)
    for (; parent !== null; parent = functions.get(parent).parent)
      if (functions.get(parent).shared)
        decline('shared-code', `Function ${key} is inside function ${parent}`)
  }
}

/**
 * `{ pool, functions, entry }`: the pool's values and the functions the entry reaches through their
 * names, by key, each `{ key, parent, shared, names: [{ name, closure }], code }`, a function after the one
 * that creates it. `shared` marks one whose code is a part of the shared array. A function no name holds any more, redeclared under the same name, is left out.
 */
export function readContainer(interpreter) {
  const { pool, functions, entry, codeKey, shared } = interpreter
  const table = new Map(objectEntries(functions))
  if (!table.has(entry)) unread('The entry is not in the function table')
  const sharedCode = readShared(table, codeKey, shared)
  const context = { codeKey, keys: table, sharedCode }
  const read = new Map()
  const visit = (key, parent) => {
    if (read.has(key)) unread(`Function ${key} is created in two places`)
    const record = readFunction(key, table.get(key), context)
    read.set(key, { ...record, parent })
    for (const { closure } of record.names)
      if (closure !== null) visit(closure, key)
  }
  visit(entry, null)
  checkShared(sharedCode, read)
  return { pool: pool.elements.map(literalValue), functions: read, entry }
}
