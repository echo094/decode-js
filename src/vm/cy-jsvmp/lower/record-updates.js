import { isNameUpdate } from '../code/follow-expression.js'

// Which stores are updates. `x++` and `x = x + 1` differ for a string, and the encoder compiles them to
// different operations, but in the model both are an addition and a store. What the bytecode says is
// recorded here, for the stage that writes `x++` again.

/** What the stores of a program say: `variables` and `members`, each a Map from key to Boolean. */
export const newUpdates = () => ({ variables: new Map(), members: new Map() })

const variableKey = (owner, name) => `${owner} ${name}`

const record = (map, key, update) =>
  map.set(key, update && (map.get(key) ?? true))

// Whether the store at `index` is the second half of `x++`: the compiler reads x, then does `++x`.
// Where the value is used, that read is stored and discarded first. Without the read it may be
// `var x = x + 1`, whose bytes are those of `++x`.
export function isPostfixUpdate(instructions, index) {
  if (!isNameUpdate(instructions, index)) return false
  const name = instructions[index].operands[0]
  const kind = (at) => instructions[at]?.operation.kind
  const reads = (at) =>
    kind(at) === 'read' &&
    kind(at - 1) === 'constant' &&
    instructions[at - 1].operands[0] === name &&
    kind(at - 2) === 'scope'
  const before = index - 7
  if (reads(before)) return true
  const { operation } = instructions[before - 1] ?? {}
  return (
    kind(before) === 'discard' &&
    operation?.kind === 'assign' &&
    reads(before - 2)
  )
}

// Whether the value could be written as `target + 1` or `target - 1`: an addition of 1, or a value
// whose own expression may move here.
function mayStep({ producer, addsOne }, copies) {
  if (addsOne) return true
  const { kind, value } = producer?.operation ?? {}
  return kind === 'assign' && value.kind === 'register' && copies(value.index)
}

/** Records a store to the variable `name`, as the function of `scope` sees it. */
export function recordVariable({ updates, scope }, name, value, update) {
  const variable = scope.variables.get(name)
  const owner =
    variable.kind === 'capture'
      ? scope.captures[variable.index].owner
      : scope.key
  if (update || mayStep(value, () => true))
    record(updates.variables, variableKey(owner, name), update)
}

/** Records a store to a property. */
export function recordMember({ updates, scope }, value, update) {
  // A variable's own value is never written where the variable is read.
  if (update || mayStep(value, ({ name }) => name === undefined))
    record(updates.members, scope.key, update)
}

/**
 * The variables whose every `x = x + 1` or `x = x - 1` is an update, as a Map from function id to
 * names, and the functions of which that holds for properties, as a Set of ids. `keys` are the
 * functions' keys in the order of their ids.
 */
export function onlyUpdates({ variables, members }, keys, names) {
  return {
    variables: new Map(
      keys.map((key, id) => [
        id,
        new Set(
          [...names.get(id).values()].filter((name) =>
            variables.get(variableKey(key, name)),
          ),
        ),
      ]),
    ),
    members: new Set(keys.map((key, id) => (members.get(key) ? id : -1))),
  }
}
