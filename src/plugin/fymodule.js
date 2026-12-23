import { decodeFymodule } from '../vm/fymodule/decode.js'
import logger from '../utility/logger.js'

/**
 * The fymodule entry, named for the `fyModule` its target registers itself as: the source with its
 * outer flattening and its bytecode islands decoded by the fymodule frontend and the shared switch
 * backend. Each loop or island the frontend cannot prove, and each wrapper it cannot inline, stays
 * as it is; the census of what was decoded and refused goes to the debug log.
 */
export default function (code) {
  const { code: decoded, census } = decodeFymodule(code)
  logger.debugLog(
    `fymodule: parseInt literals folded ${census.literals.folded}, kept ${census.literals.kept}, ` +
      `aliases refused ${census.literals.refusals.length}; ` +
      `wrappers inlined ${census.wrappers.inlined}, refused ${census.wrappers.refusals.length}; ` +
      `loops lowered ${census.loops.lowered.length}, switched ${census.loops.switched.length}, ` +
      `refused ${census.loops.refusals.length}; ` +
      `islands decoded ${census.islands.decoded.length}, refused ${census.islands.refusals.length}`,
  )
  return decoded
}
