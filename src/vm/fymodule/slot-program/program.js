import { declines } from '../../decline.js'
import { VM_SWITCH_SCHEMA } from '../../switch/model/model.js'
import { emitVmSwitchProgram } from '../../switch/to-source.js'
import { foldDecidedTests } from '../flag-folds/decided-tests.js'
import { foldLoopFlags } from '../flag-folds/loop-flags.js'
import {
  frameFunctions,
  markVariables,
  nameFrameFunctions,
} from './emitted-marks.js'
import { FrameLowering } from './frame-lowering.js'
import { readSlotProgram } from './frames.js'
import { writeHostDeclarations } from './host-declarations.js'
import { checkSwitchedStates } from './loops.js'
import { SlotProgram } from './program-state.js'

// The slot program as one program model, and its writing in place of the outer function: each
// frame a function of the model, its slots registers, its host code (parameters, named locals,
// enclosing variables, globals) as given.

const { decline } = declines('fymodule-frontend')

/**
 * The program model of `ast`'s slot program, or a `fymodule-frontend` refusal: `{ model, record }`.
 * Each frame is a function of the model (the root id 0, with no parameter; any other with its
 * parameters as `hostParams`).
 */
export function lowerSlotProgram(ast) {
  const record = readSlotProgram(ast)
  const program = new SlotProgram(ast, record)
  checkSwitchedStates(program)
  let functions
  try {
    functions = record.frames.map((frame) => ({
      frame,
      ...new FrameLowering(program, frame).lower(),
    }))
  } finally {
    program.untag()
  }
  program.cases.patch()
  const frames = functions.map(({ frame, registerCount, params, hasRest }) => ({
    id: frame.id,
    startPc: program.entryLabel(frame).pc,
    regCount: registerCount,
    paramCount: 0,
    captureCount: frame.captures.length,
    hasRest,
    ...(frame.id === 0 ? {} : { hostParams: params }),
  }))
  const model = {
    schemaVersion: VM_SWITCH_SCHEMA,
    storage: {
      kind: 'register-machine',
      functions: frames.map(({ id, regCount, captureCount }) => ({
        id,
        registerCount: regCount,
        captureCount,
      })),
    },
    functions: { functions: frames },
    instructionsByFunction: new Map(
      functions.map(({ frame, cases }) => [frame.id, cases]),
    ),
    instructionCount: functions.reduce(
      (sum, { cases }) => sum + cases.length,
      0,
    ),
  }
  return { model, record }
}

/**
 * The first-pass flag folds on each frame of the slot program's model, in place, as on a loop's
 * region model: `foldDecidedTests`, then `foldLoopFlags`, the frame's function the host. Returns
 * `{ tests: { decided, kept }, flags: { folded, kept } }`, summed over the frames.
 */
function foldFrameFlags(model, record) {
  const tests = { decided: 0, kept: 0 }
  const flags = { folded: 0, kept: 0 }
  for (const frame of record.frames) {
    const decided = foldDecidedTests(model, frame.node, frame.id)
    const folded = foldLoopFlags(model, frame.node, frame.node, frame.id)
    tests.decided += decided.decided
    tests.kept += decided.kept
    flags.folded += folded.folded
    flags.kept += folded.kept
  }
  return { tests, flags }
}

/**
 * Lowers `ast`'s slot program and writes it in place: the outer function's body becomes the body
 * the backend wrote for the root, each frame's flags folded first (`foldFrameFlags`), each
 * host declaration written back in the source's shape (`writeHostDeclarations`), each variable
 * it wrote marked, a slot's as a slot (`markVariables`). Returns the backend's result with
 * `folds`, the flag folds' counts, `functions`, each function written for a frame other than the
 * root with the input function the frame lowered (`frameFunctions`), `named`, how many of them
 * were given their input's own name (`nameFrameFunctions`), `hoisted`, the declarations written
 * and kept, and `marks`, the variables written for slots and for temporaries; a refusal
 * (`fymodule-frontend` or `vm-switch`) leaves `ast` as it was.
 */
export function writeSlotProgram(ast) {
  const { model, record } = lowerSlotProgram(ast)
  const folds = foldFrameFlags(model, record)
  const emitted = emitVmSwitchProgram(model)
  // The shell `(function () { function root() {…} root(); })();` holds nothing else (no for-in
  // enumeration helper).
  const [shell] = emitted.tree.program.body
  const inner = shell?.expression?.callee?.body?.body
  if (emitted.tree.program.body.length !== 1 || inner?.length !== 2)
    decline('slot-program-shell', 'The program shell holds more than the root')
  const hoisted = writeHostDeclarations(emitted.root)
  const marks = markVariables(
    emitted.root,
    emitted.variables,
    record,
    emitted.run,
  )
  const functions = frameFunctions(emitted.root, record)
  const named = nameFrameFunctions(functions)
  record.root.body = emitted.root.body
  return { ...emitted, folds, hoisted, marks, functions, named }
}
