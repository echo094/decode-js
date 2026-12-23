// The slot program's test harness: a hand-written program written in place by `writeSlotProgram`,
// and its decode run against it in a Node `vm` context.
import { expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import { scriptTimeout } from '../../helper.js'
import {
  lowerSlotProgram,
  writeSlotProgram,
} from '../../../src/vm/fymodule/slot-program/program.js'
import { emitVmSwitchProgram } from '../../../src/vm/switch/to-source.js'
import { declines } from '../../../src/vm/decline.js'
import { markSwitched } from '../../../src/vm/fymodule/dispatcher/slot-switch.js'
import * as t from '@babel/types'

const { accepted, refused } = declines('fymodule-frontend')

export const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.parse(JSON.stringify(context.RESULT ?? null))
}

// Marks each loop written as one switch level, `for (S = c; void 0 !== S;) { switch (m & S) {…} }`,
// with its record, as the loop lowering's switch level leaves it.
function markSwitchedLoops(ast) {
  t.traverseFast(ast, (node) => {
    const dispatch = node.body?.body?.[0]
    if (
      !t.isForStatement(node) ||
      !t.isAssignmentExpression(node.init) ||
      node.body.body?.length !== 1 ||
      !t.isSwitchStatement(dispatch) ||
      !t.isBinaryExpression(dispatch.discriminant, { operator: '&' })
    )
      return
    const state = node.init.left
    markSwitched(
      node,
      { state, initial: node.init.right.value },
      dispatch.discriminant.left.value,
    )
  })
}

export const write = (source) => {
  const ast = parse(source, { sourceType: 'script' })
  markSwitchedLoops(ast)
  let record
  try {
    record = accepted(writeSlotProgram(ast))
  } catch (error) {
    record = refused(error)
  }
  return { ...record, code: generate(ast).code }
}

// The decode of `source`, run against it; returns the decoded text.
export const decoded = (source) => {
  const { ok, diagnostic, code } = write(source)
  expect(diagnostic ?? null).toBeNull()
  expect(ok).toBe(true)
  expect(code).not.toMatch(/\b[vl]\[/)
  expect(run(code)).toEqual(run(source))
  return code
}

// The decode of `source` with `fold(model, record)` run on the slot program's model before the
// backend writes it, run against it; returns the decoded text.
export const decodedFolded = (source, fold) => {
  const ast = parse(source, { sourceType: 'script' })
  markSwitchedLoops(ast)
  const { model, record } = lowerSlotProgram(ast)
  fold(model, record)
  const emitted = emitVmSwitchProgram(model)
  record.root.body = emitted.root.body
  const code = generate(ast).code
  expect(code).not.toMatch(/\b[vl]\[/)
  expect(run(code)).toEqual(run(source))
  return code
}
