import { decline } from '../refusal/refusal.js'
import { Label } from './function-code.js'

// Which variable each name of the code is. At run time a scope is an object that inherits from the
// scope of the function that created it, so a name belongs to the nearest function that lists it.

// The pool index of the name a scope push is for: an operation that takes the name as its operand,
// or the constant that follows.
function nameIndex(instruction) {
  const { kind } = instruction?.operation ?? {}
  return ['constant', 'set-own', 'step'].includes(kind)
    ? instruction.operands[0]
    : null
}

function namesUsed({ instructions }, pool, key) {
  const names = new Set()
  instructions.forEach(({ pc, operation }, index) => {
    if (operation.kind !== 'scope') return
    const name = pool[nameIndex(instructions[index + 1])]
    if (typeof name !== 'string')
      decline('unresolved-name', `The scope at ${pc} of ${key} has no name`)
    names.add(name)
  })
  return names
}

function ownerOf(name, key, functions) {
  for (let at = key; at !== null; at = functions.get(at).parent)
    if (functions.get(at).names.some((own) => own.name === name)) return at
  return null
}

/**
 * The scope of every function, by key: `{ key, root, declaration, entry, closures, captures, variables }`.
 * `declaration` marks one known to be a function declaration. `entry` is the place its code starts at. `closures` maps
 * a name to the nested function it holds. `captures` lists the variables of enclosing functions the
 * function or one inside it uses, `{ owner, name }`. `variables` maps each name the function uses to
 * `{ kind: 'local', name }`, `{ kind: 'capture', index }`, `{ kind: 'arguments' }` or
 * `{ kind: 'global', name }`. `codes` holds each function's instructions by key.
 */
export function resolveScopes({ pool, functions }, codes) {
  const scopes = new Map()
  for (const [key, { names, parent, shared }] of functions) {
    const held = names.filter(({ closure }) => closure !== null)
    scopes.set(key, {
      key,
      root: parent === null,
      declaration: shared,
      entry: new Label(),
      closures: new Map(held.map(({ name, closure }) => [name, closure])),
      captures: [],
      variables: new Map(),
    })
  }
  // The index of an outer variable among a function's captures, which every function between it and
  // the owner needs too.
  const capture = (key, owner, name) => {
    const { captures } = scopes.get(key)
    // One name seen from one function has one owner.
    const known = captures.findIndex((each) => each.name === name)
    if (known >= 0) return known
    const { parent } = functions.get(key)
    if (parent !== owner) capture(parent, owner, name)
    return captures.push({ owner, name }) - 1
  }
  const variableOf = (key, name) => {
    const owner = ownerOf(name, key, functions)
    if (owner === key) return { kind: 'local', name }
    // Every function's scope has an `arguments` of its own.
    if (name === 'arguments' && !scopes.get(key).root)
      return { kind: 'arguments' }
    if (owner === null) return { kind: 'global', name }
    return { kind: 'capture', index: capture(key, owner, name) }
  }
  for (const [key, { variables }] of scopes)
    for (const name of namesUsed(codes.get(key), pool, key))
      variables.set(name, variableOf(key, name))
  return scopes
}
