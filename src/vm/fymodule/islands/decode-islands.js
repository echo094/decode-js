import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { emitVmSwitchProgram } from '../../switch/to-source.js'
import { findIslands } from './find-islands.js'
import { lowerIsland } from './lower.js'
import { markMachineryCapture } from '../machinery-captures/machinery-captures.js'
import { builtinCaptures, readPrelude } from './prelude.js'
import { readIsland } from './read-island.js'

// The island decode: each island read, lowered to a program model and written by the shared
// backend; its program (`(function () { … })()`, whose value is `undefined`) stands where the
// owner's IIFE call stood, whose value is `undefined` too. An island refused anywhere stays as it
// is.

const { accepted, refused } = declines('fymodule-frontend')

// The program's call expression for one island, or throws its refusal.
function programCall(island, helpers) {
  const top = island.functions[1]
  if (!helpers.has(top)) helpers.set(top, readPrelude(top))
  const read = readIsland(island, top, helpers.get(top))
  if (read.refusal) return { refusal: read.refusal, detail: read.detail }
  const lowered = lowerIsland(read)
  if (lowered.refusal) return lowered
  const { tree } = emitVmSwitchProgram(lowered.model)
  return {
    call: read.owner.call,
    replacement: tree.program.body[0].expression,
    functions: lowered.model.functions.functions.length,
    prelude: { top, helpers: helpers.get(top) },
  }
}

// Replaces each node of `replacements` (node to node) found under `root`.
function replaceNodes(root, replacements) {
  for (const key of t.VISITOR_KEYS[root.type] ?? []) {
    const value = root[key]
    if (Array.isArray(value))
      value.forEach((item, index) => {
        if (!item) return
        if (replacements.has(item)) value[index] = replacements.get(item)
        else replaceNodes(item, replacements)
      })
    else if (value && typeof value.type === 'string') {
      if (replacements.has(value)) root[key] = replacements.get(value)
      else replaceNodes(value, replacements)
    }
  }
}

/**
 * Decodes the bytecode islands of `ast` in place. Returns `{ decoded, refusals, programs }`:
 * `decoded` each `{ line, functions }`, the island's line and its program's function count;
 * `refusals` each `{ code, message, line }`, the matcher's, the reads', the lowering's and the
 * backend's; `programs` one `{ call, top, helpers }` per decoded island: its program call node now
 * in `ast`, the outer function whose prelude it reads, and that prelude's helpers. The built-ins the
 * prelude of a decoded island's outer function captures are marked (`isMachineryCapture`).
 */
export function decodeIslands(ast) {
  const found = findIslands(ast)
  const helpers = new Map()
  const decoded = []
  const refusals = found.refusals.map(({ code, line }) => ({
    code,
    message: code,
    line,
  }))
  const replacements = new Map()
  const programs = []
  for (const island of found.islands) {
    let record
    try {
      record = accepted(programCall(island, helpers))
    } catch (error) {
      record = refused(error, {
        fallback: 'unexpected-exception',
        owners: ['fymodule-frontend', 'vm-switch'],
      })
    }
    const result = record.ok ? record.result : null
    if (!result?.call) {
      refusals.push({
        code: result?.refusal ?? record.diagnostic.code,
        message: result?.detail ?? record.diagnostic?.message ?? '',
        line: island.line,
      })
      continue
    }
    replacements.set(result.call, result.replacement)
    programs.push({ call: result.replacement, ...result.prelude })
    decoded.push({ line: island.line, functions: result.functions })
  }
  // The prelude's built-ins are the interpreters' helpers.
  for (const top of new Set(programs.map((program) => program.top)))
    builtinCaptures(top).forEach(markMachineryCapture)
  replaceNodes(ast, replacements)
  return { decoded, refusals, programs }
}
