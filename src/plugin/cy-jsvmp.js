import { decodeCyJsvmp } from '../vm/cy-jsvmp/decode.js'
import logger from '../utility/logger.js'

/**
 * The cy-jsvmp entry: a program encoded by cy_jsvmp's plain edition, decoded whole. A program that is
 * refused comes back unchanged, and the reason is logged.
 */
export default function (code) {
  const { ok, result, diagnostic } = decodeCyJsvmp(code)
  if (ok) return result.output
  logger.error(
    `cy-jsvmp: not decoded (${diagnostic.code}): ${diagnostic.message}`,
  )
  return code
}
