import * as t from '@babel/types'
import { renameVariables } from './variables.js'

/** A variable's name in the bytecode; null when it has none, or one that cannot be declared. */
export function nameOf({ functionId, register }, names) {
  const own = names.get(functionId).get(register)
  return own !== undefined && t.isValidIdentifier(own) && own !== 'arguments'
    ? own
    : null
}

/**
 * Gives every variable its name in the bytecode. Those are the source's for a name the encoder's
 * renaming leaves alone, and `c_f_<n>` otherwise. A register that is no variable of the source keeps
 * the backend's name, and so does a variable whose name cannot be declared.
 */
export function restoreNames({ tree, variables }, names) {
  const renames = new Map()
  for (const [name, variable] of variables) {
    const own = nameOf(variable, names)
    if (own !== null) renames.set(name, own)
  }
  renameVariables(tree, renames)
}
