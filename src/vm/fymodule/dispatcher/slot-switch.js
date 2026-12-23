import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { evaluateConstant } from './constant-value.js'
import { decline, readInit } from './dispatcher.js'
import { specializeState } from './specialize.js'
import { childNodes, ownDeclarations, ownNodes } from '../syntax/walks.js'

// A flattened loop whose state other code may write (an array slot reached by a dynamic index)
// cannot become a region model: no case shows every write. Its two dispatch levels, the header's
// bit fields and the switch over one of them, still become one: the header and the discriminant
// read the state only through masks, so `mask & S` decides everything the dispatcher computes.
// Each value under the mask is specialized as a region state is; the values whose statements are
// the same share one case. The loop, its test and every write of the state stay as they are.
// The loop keeps the dispatcher's proved facts, its state, initial value and mask, as its record:
// once the islands are decoded no dynamic index may reach the state any longer, and the walk after
// them reads the loop back by that record to lower it.

// The largest mask whose values are enumerated: every one is specialized.
const MAX_MASK_BITS = 12

const isShift = (node) =>
  t.isBinaryExpression(node) &&
  (node.operator === '>>' || node.operator === '>>>')

const isFieldWidth = (node) =>
  t.isNumericLiteral(node) && Number.isInteger(node.value) && node.value >= 0

// The bits of the state one read `C & S`, `C & S >> k` or `C & S >>> k` (either operand order of
// `&`) depends on, or null when the read is not such a field.
function fieldBits(read, parent, grandparent) {
  let shift = 0
  let operand = read
  let field = parent
  if (isShift(parent) && parent.left === read) {
    if (!isFieldWidth(parent.right) || parent.right.value > 31) return null
    shift = parent.right.value
    operand = parent
    field = grandparent
  }
  if (!t.isBinaryExpression(field, { operator: '&' })) return null
  const width = field.left === operand ? field.right : field.left
  if (!isFieldWidth(width)) return null
  const bits = width.value * 2 ** shift
  return bits < 2 ** 31 ? bits : null
}

// The mask of the state bits the header and the discriminant read; any other read of the state
// refuses.
function dispatchMask(dispatcher) {
  let mask = 0
  const roots = [
    ...dispatcher.header.map((d) => d.init),
    dispatcher.dispatch.discriminant,
  ]
  for (const root of roots) {
    const visit = (node, parent, grandparent) => {
      if (t.isNodesEquivalent(node, dispatcher.state)) {
        const bits = fieldBits(node, parent, grandparent)
        if (bits === null)
          decline(
            'slot-mask',
            'The dispatcher reads the state outside a bit field',
          )
        mask |= bits
        return
      }
      for (const child of childNodes(node)) visit(child, node, parent)
    }
    visit(root, null, null)
  }
  return mask
}

// Every value with no bits outside the mask.
function maskValues(mask) {
  const values = []
  for (let value = mask; ; value = (value - 1) & mask) {
    values.push(value)
    if (value === 0) break
  }
  return values.reverse()
}

const ABRUPT = (node) =>
  t.isBreakStatement(node) ||
  t.isContinueStatement(node) ||
  t.isReturnStatement(node) ||
  t.isThrowStatement(node)

// The names a list declares by `var` outside nested functions, and whether it declares a function.
function declarations(statements) {
  const names = statements
    .flatMap(ownDeclarations)
    .filter(({ kind }) => kind === 'var')
    .flatMap((node) => Object.keys(t.getBindingIdentifiers(node)))
  const functions = statements.some((statement) =>
    ownNodes(statement).some((node) => t.isFunctionDeclaration(node)),
  )
  return { names: new Set(names), functions }
}

// A state's statements as one case's: what follows a top-level abrupt statement never runs and
// is cut, and a list that can run off its end gets the `break` the switch's end gave it.
function caseBody(statements) {
  const end = statements.findIndex(ABRUPT)
  return end < 0
    ? [...statements, t.breakStatement()]
    : statements.slice(0, end + 1)
}

/**
 * The loop's body as one switch level, `{ switch (mask & S) { case v: ... } }`, or a refusal.
 * `lost` are the `var` names the switch declared that no case keeps, which the host must still
 * declare; `arms` the distinct cases.
 */
export function oneSwitchLevel(dispatcher) {
  const original = declarations(
    dispatcher.dispatch.cases.flatMap((switchCase) => switchCase.consequent),
  )
  if (original.functions)
    decline('slot-arm-function', 'A case declares a function')
  const mask = dispatchMask(dispatcher)
  if (mask >= 2 ** MAX_MASK_BITS)
    decline(
      'slot-mask-wide',
      `The state mask ${mask} has too many values to specialize`,
    )
  const arms = new Map()
  for (const value of maskValues(mask)) {
    const statements = specializeState(dispatcher, value)
    if (!statements.length) continue
    const body = caseBody(statements)
    const key = generate(t.blockStatement(body), { compact: true }).code
    if (!arms.has(key)) arms.set(key, { values: [], body })
    arms.get(key).values.push(value)
  }
  // A `var` only a cut tail or an unreached case declared still declares its name in the host.
  const kept = declarations(
    [...arms.values()].flatMap(({ body }) => body),
  ).names
  const lost = [...original.names].filter((name) => !kept.has(name))
  const cases = [...arms.values()].flatMap(({ values, body }) =>
    values.map((value, index) =>
      t.switchCase(
        t.numericLiteral(value),
        index === values.length - 1 ? body : [],
      ),
    ),
  )
  const discriminant = t.binaryExpression(
    '&',
    t.numericLiteral(mask),
    t.cloneNode(dispatcher.state, true),
  )
  return {
    body: t.blockStatement([t.switchStatement(discriminant, cases)]),
    lost,
    arms: arms.size,
    mask,
  }
}

/**
 * Marks `loop`, now one switch level over `mask`, with its dispatcher's record. The record lives in
 * the loop's `extra`, which `cloneNode` carries, so a switched loop an outer switch level copies
 * into its cases keeps it.
 */
export function markSwitched(loop, dispatcher, mask) {
  loop.extra = {
    ...loop.extra,
    fymoduleSwitched: {
      state: dispatcher.state,
      initial: dispatcher.initial,
      mask,
    },
  }
}

/** Whether `node` is a loop the switch level made. */
export const isSwitchedLoop = (node) =>
  t.isForStatement(node) && !!node.extra?.fymoduleSwitched

/**
 * A switched loop read back as a dispatcher by its record: no header, the switch over `mask & S`
 * as its dispatch, so each state value decodes to the case its masked value selects. A switch or
 * an initial write that is no longer the one the switch level made refuses.
 */
export function readSwitchedLoop(loop) {
  const { state, initial, mask } = loop.extra.fymoduleSwitched
  const body = t.isBlockStatement(loop.body) ? loop.body.body : []
  const dispatch = body.length === 1 ? body[0] : null
  if (
    !t.isSwitchStatement(dispatch) ||
    !t.isNodesEquivalent(
      dispatch.discriminant,
      t.binaryExpression('&', t.numericLiteral(mask), state),
    )
  )
    decline('switched-shape', 'The switched loop is no longer one switch level')
  const { prefix, value } = readInit(loop, state)
  if (evaluateConstant(value)?.value !== initial)
    decline('switched-shape', 'The switched loop no longer starts at its state')
  return { loop, state, prefix, initial, header: [], bare: [], dispatch }
}
