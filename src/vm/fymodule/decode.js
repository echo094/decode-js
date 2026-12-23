import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import traverse from '@babel/traverse'
import uncomputeMember from '../../visitor/atomic/uncompute-member.js'
import { declines } from '../decline.js'
import { foldBoundCalls } from './bound-calls.js'
import { recoverBuiltinCaptures } from './builtin-captures.js'
import { foldHostTemporaries, foldIslandRegisters } from './fold-temporaries.js'
import {
  recordFunctionSources,
  restoreFunctionSources,
} from './function-sources.js'
import { decodeIslands } from './islands/decode-islands.js'
import { inlineIslandPrograms } from './islands/inline-programs.js'
import { renameIslandBindings } from './islands/rename-bindings.js'
import { LoopLowering } from './loop-lowering.js'
import { splitMergedFunctions } from './merged-functions.js'
import { foldParseIntLiterals } from './parse-int-literals.js'
import { writeSlotProgram } from './slot-program/program.js'
import {
  isCaughtError,
  isRegisterVariable,
  isSlotVariable,
} from './slot-arrays/slot-arrays.js'
import { decodeStringRecipes } from './string-recipes.js'
import { decodeInlineStrings } from './inline-strings.js'
import { decodeStringTables } from './string-tables.js'
import { foldStringNames } from './string-names.js'
import { splitTemporaryWebs } from './temporary-webs.js'
import { countUnreadParameters } from './unread-parameters.js'
import { removeUnreadWrites } from './unread-writes.js'
import { inlineWrappers } from './wrappers.js'
import { writeForClauses } from '../switch/to-source.js'
import { programPath } from './syntax/program-path.js'

// The fymodule decoder's driver: every stage in the order `decodeFymodule` calls them. What each
// needs from the ones before:
//
// - Loops are lowered innermost first, so an outer loop's states carry each inner region as host
//   statements. A loop whose state the islands may write is one switch level until they are decoded.
// - The islands are read once their interpreters are no longer split over loop states; the names
//   their programs declare then leave the backend's namespace, which the slot program's variables
//   take next.
// - The string stages read the captured built-ins, the direct calls and the split functions.
// - The unread writes go last, and the host folds run again after them until nothing changes.
// - A function's text is recorded before the first stage and its reads written back after the last,
//   since every stage that rewrites a function changes it.
// - Member names and `for` clauses are written over the finished output: no stage before meets a
//   loop's counter in a `for` head.
//
// A loop, an island or the slot program that is refused stays as it is.

const { accepted, refused } = declines('fymodule-frontend')

// The bindings named in the backend's `__recovered_` namespace whose identifier carries none of the
// slot program's marks (a slot's, a temporary's, a caught error's): what the island programs'
// rename (`renameIslandBindings`) or a refused stage left there. Selected by the mark, never by the
// name's spelling past the prefix.
function backendBindings(ast) {
  const found = new Set()
  traverse.cache.clear()
  traverse(ast, {
    Scopable(path) {
      for (const [name, binding] of Object.entries(path.scope.bindings))
        if (
          name.startsWith('__recovered_') &&
          !isRegisterVariable(binding.identifier) &&
          !isSlotVariable(binding.identifier) &&
          !isCaughtError(binding.identifier)
        )
          found.add(binding)
    },
  })
  return found.size
}

// The parameters of split functions nothing reads that the unread stage left, read on the output tree
// by the split's marks.
function unreadParameters(ast) {
  traverse.cache.clear()
  return countUnreadParameters(programPath(ast))
}

// The slot program written in place (`writeSlotProgram`): `{ census, excluded }`, the census
// `{ written, folds, hoisted, marks, named }` or `{ written: false, refusal }`, and the names of the
// variables the backend wrote (none when it is refused, which leaves the tree as it was). Each
// frame's function written anew takes the text `texts` recorded for the input's.
function slotProgramStage(ast, texts) {
  let record
  try {
    record = accepted(writeSlotProgram(ast))
  } catch (error) {
    record = refused(error, {
      fallback: 'unexpected-exception',
      owners: ['fymodule-frontend', 'vm-switch'],
    })
  }
  if (!record.ok)
    return {
      census: { written: false, refusal: record.diagnostic },
      excluded: new Set(),
    }
  const { folds, hoisted, marks, variables, functions, named } = record.result
  // A frame's function is written anew: it carries the text recorded for the input's.
  for (const { input, written } of functions)
    if (texts.has(input)) texts.set(written, texts.get(input))
  return {
    census: { written: true, folds, hoisted, marks, named },
    excluded: new Set(variables.keys()),
  }
}

// Every member key that is a string and an identifier written as the property, `x["slice"]` as
// `x.slice`: the stages before write a decoded string into a computed key as the literal, and none
// chooses the spelling. Returns how many.
function writeMemberNames(ast) {
  const state = { changes: 0 }
  traverse.cache.clear()
  traverse(ast, uncomputeMember, undefined, state)
  return state.changes
}

// The host runs, the string-name fold and the unread stage again, in turn, until neither fold
// changes anything: the unread stage's reductions make folds and copies of their own (`a = b = c`
// with `b` unread is the copy `a = c`), and keys the string-name fold reads (`x[t = K]` with `t`
// unread is `x[K]`). Returns `{ rounds, folded, joined, copies, keys, reads, writes, values,
// declarations, parameters }`, summed over the rounds that changed something; `keys` and `reads`, the
// string-name fold's keys and other reads folded.
function settleAfterUnread(ast, captures, proved) {
  const total = {
    rounds: 0,
    folded: 0,
    joined: 0,
    copies: 0,
    keys: 0,
    reads: 0,
    writes: 0,
    values: 0,
    declarations: 0,
    parameters: 0,
  }
  for (;;) {
    const host = foldHostTemporaries(ast)
    const { folded: keys, reads } = foldStringNames(ast, captures)
    if (!host.folded && !host.joined && !host.copies && !keys && !reads)
      return total
    const unread = removeUnreadWrites(ast, captures, proved)
    total.rounds++
    total.keys += keys
    total.reads += reads
    for (const counts of [host, unread])
      for (const [key, value] of Object.entries(counts)) total[key] += value
  }
}

/**
 * Decodes a fymodule source's outer flattening and its bytecode islands. Returns
 * `{ code, census }`, the census each stage's own counts and refusals under the stage's name, and
 * three of the driver's: `backendBindings`, the names left in the backend's namespace that the slot
 * program did not write, `unreadParameters`, those of the split functions left, and `memberNames`,
 * the member keys written as the property they name.
 */
export function decodeFymodule(source) {
  const ast = parse(source, { sourceType: 'script' })
  const texts = recordFunctionSources(ast, source)
  const literals = foldParseIntLiterals(ast)
  const wrappers = inlineWrappers(ast)
  const loops = new LoopLowering(ast)
  loops.rewrite(ast.program, [ast.program])
  const { programs, ...islands } = decodeIslands(ast)
  const registers = foldIslandRegisters(ast, programs)
  const inlined = inlineIslandPrograms(ast, programs)
  const islandNames = renameIslandBindings(ast, programs)
  const { census: slotProgram, excluded } = slotProgramStage(ast, texts)
  const webs = splitTemporaryWebs(ast, excluded)
  const temporaries = foldHostTemporaries(ast)
  const { captures, census: builtins } = recoverBuiltinCaptures(ast)
  const boundCalls = foldBoundCalls(ast, captures)
  const merged = splitMergedFunctions(ast, captures)
  const strings = decodeStringTables(ast, captures)
  const { census: recipes, proved } = decodeStringRecipes(ast, captures)
  const inline = decodeInlineStrings(ast, captures)
  const afterStrings = foldHostTemporaries(ast)
  const names = foldStringNames(ast, captures)
  const unread = removeUnreadWrites(ast, captures, proved)
  const afterUnread = settleAfterUnread(ast, captures, proved)
  const functionSources = restoreFunctionSources(ast, texts, captures)
  const memberNames = writeMemberNames(ast)
  writeForClauses(ast)
  return {
    code: generate(ast).code,
    census: {
      literals,
      wrappers,
      loops: {
        lowered: loops.lowered,
        switched: loops.switched,
        refusals: loops.refusals,
      },
      islands,
      registers,
      programs: inlined,
      islandNames,
      slotProgram,
      webs,
      temporaries,
      builtins,
      boundCalls,
      merged,
      strings,
      recipes,
      inline,
      afterStrings,
      names,
      unread,
      afterUnread,
      functionSources,
      memberNames,
      backendBindings: backendBindings(ast),
      unreadParameters: unreadParameters(ast),
    },
  }
}
