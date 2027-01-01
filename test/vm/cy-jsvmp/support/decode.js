import { restoreInterpreter } from '../../../../src/vm/cy-jsvmp/interpreter/restore-interpreter.js'
import { findInterpreter } from '../../../../src/vm/cy-jsvmp/source/find-interpreter.js'
import { readContainer } from '../../../../src/vm/cy-jsvmp/source/read-container.js'
import { readHandlers } from '../../../../src/vm/cy-jsvmp/handlers/read-handlers.js'
import { decodeContainer } from '../../../../src/vm/cy-jsvmp/decode.js'
import { parseScript } from './variants.js'

// The interpreter of an encoded program of either edition.
export function interpreterOf(encoded) {
  const tree = parseScript(encoded)
  restoreInterpreter(tree)
  return findInterpreter(tree)
}

// The decode of an encoded program with the records of its stages; a refusal is thrown.
export function decodeEncoded(encoded) {
  const interpreter = interpreterOf(encoded)
  return decodeContainer(readContainer(interpreter), readHandlers(interpreter))
}
