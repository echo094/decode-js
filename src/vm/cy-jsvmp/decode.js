import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { emitVmSwitchProgram, writeForClauses } from '../switch/to-source.js'
import { accepted, decline, refused } from './refusal/refusal.js'
import { restoreInterpreter } from './interpreter/restore-interpreter.js'
import { findInterpreter } from './source/find-interpreter.js'
import { readContainer } from './source/read-container.js'
import { readHandlers } from './handlers/read-handlers.js'
import { readCode } from './code/read-code.js'
import { restoreSharedCalls } from './code/restore-shared-calls.js'
import { joinReadBacks } from './code/join-read-backs.js'
import { discardsStatements, markUpdates } from './code/counted-updates.js'
import { recoverControl } from './code/recover-control.js'
import { resolveScopes } from './lower/resolve-scopes.js'
import { lowerProgram } from './lower/lower-program.js'
import { joinVariables } from './after/variables.js'
import { restorePostfixUpdates } from './after/postfix-updates.js'
import { cleanOutput } from './after/clean-output.js'
import { restoreNames } from './after/restore-names.js'

function parseInput(source) {
  try {
    return parse(source, { sourceType: 'script' })
  } catch (error) {
    return decline('not-cy-jsvmp', `The input does not parse: ${error.message}`)
  }
}

/** The program of a container whose handlers do `operations`, as JavaScript. */
export function decodeContainer(container, operations) {
  const { pool, functions } = container
  const code = new Map()
  const control = new Map()
  const read = new Map()
  for (const [key, own] of functions) {
    const raw = readCode(own, operations)
    read.set(key, restoreSharedCalls(raw, own, pool, operations))
  }
  const discards = discardsStatements([...read.values()])
  for (const [key, own] of read) {
    const joined = joinReadBacks(own, pool, operations, discards)
    code.set(key, markUpdates(joined, pool))
    control.set(key, recoverControl(code.get(key), pool))
  }
  const scopes = resolveScopes(container, code)
  const lowered = lowerProgram(container, { code, control, scopes })
  const { model, names, updates } = lowered
  const program = emitVmSwitchProgram(model)
  joinVariables(program, names)
  restorePostfixUpdates(program, names, updates)
  writeForClauses(program.tree)
  restoreNames(program, names)
  cleanOutput(program, names)
  return { output: generate(program.tree).code, model, names, scopes, updates }
}

/**
 * Decodes one program encoded by any edition of cy_jsvmp: a record `{ ok, result, diagnostic }`, `result.output`
 * being the program, or a refusal's code and message. Nothing of the input runs.
 */
export function decodeCyJsvmp(source) {
  try {
    const tree = parseInput(source)
    restoreInterpreter(tree)
    const interpreter = findInterpreter(tree)
    const container = readContainer(interpreter)
    const { output } = decodeContainer(container, readHandlers(interpreter))
    return accepted({ output })
  } catch (error) {
    return refused(error, { owners: ['cy-jsvmp', 'vm-switch'] })
  }
}
