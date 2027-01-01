import { decline } from '../refusal/refusal.js'
import { Label, Register } from './function-code.js'
import { popTarget } from './lower-values.js'

// `try` statements. A protected range is entered by a setup and left by a `handler-pop`; one with a
// finalizer is left through it, a register telling the finalizer where to go on.

const holds = ({ start, end }, pc) => start <= pc && pc < end

/**
 * The protected ranges of a function, outermost first, each `{ kind, start, end }` with the registers
 * and places its exits use. A `try` with both parts is a finalizer's range around a handler's.
 */
export function protectedRanges({ tries }) {
  return tries.flatMap(({ pc, block, handler, finalizer }) => {
    const { start } = block
    const ranges = []
    if (finalizer)
      ranges.push({
        kind: 'finally',
        pc,
        start,
        end: finalizer.start,
        entry: finalizer.start,
        continuation: new Register({ role: `continuation ${pc}` }),
        payload: new Register({ role: `payload ${pc}` }),
        throwPad: new Label(),
        pads: [],
      })
    if (handler)
      ranges.push({
        kind: 'catch',
        pc,
        start,
        end: block.end,
        entry: handler.start,
        handler,
      })
    return ranges
  })
}

const rangeOf = ({ ranges }, pc, kind) =>
  ranges.find((range) => range.pc === pc && range.kind === kind)

/** Leaves `ranges`, innermost first, for `final`: a jump, or a return whose value follows. */
function leave({ code }, ranges, final) {
  for (const [index, range] of ranges.entries()) {
    if (range.kind === 'catch') {
      code.emit({ kind: 'handler-pop' })
      continue
    }
    const { payload, continuation } = range
    const returned = final.kind === 'return'
    if (returned) code.copy(payload, final.source)
    const label = new Label()
    code.assignLiteral(continuation, label)
    code.emit({ kind: 'handler-pop' })
    code.emit({ kind: 'jump', target: code.labelAt(range.entry) })
    range.pads.push({
      label,
      ranges: ranges.slice(index + 1),
      final: returned ? { kind: 'return', source: payload } : final,
    })
    return
  }
  code.emit(final)
}

/** A jump to `target` or, for null, a return of `source`, from `pc`. */
export function lowerExit(lowering, pc, target, source) {
  const { code, ranges } = lowering
  const crossed = ranges
    .filter((range) => holds(range, pc))
    .filter((range) => target === null || !holds(range, target))
    .reverse()
  const final =
    target === null
      ? { kind: 'return', source }
      : { kind: 'jump', target: code.labelAt(target) }
  leave(lowering, crossed, final)
}

// The handler's parameter, which its first instructions store.
function parameterOf({ instructions, pool }, { pc, handler }) {
  const first = instructions.indexAt.get(handler.start)
  const [, constant, store] = instructions.instructions.slice(first, first + 3)
  if (store?.operation.kind !== 'assign-caught')
    decline('unread-try', `The handler of the try at ${pc} takes no exception`)
  return new Register({ name: pool[constant.operands[0]] })
}

export function lowerTry(lowering, { pc }) {
  const { code, control } = lowering
  const statement = control.tries.find((each) => each.pc === pc)
  const outer = rangeOf(lowering, pc, 'finally')
  const inner = rangeOf(lowering, pc, 'catch')
  if (outer) {
    const { continuation, payload, throwPad, entry } = outer
    const target = code.labelAt(entry)
    code.emit({
      kind: 'finally-setup',
      target,
      continuation,
      payload,
      throwPad,
    })
    code.arrive(entry)
    outer.tail = new Label()
  }
  if (inner) {
    code.emit({
      kind: 'catch-setup',
      target: code.labelAt(inner.entry),
      exceptionRegister: parameterOf(lowering, inner),
      layoutEnd: outer ? outer.tail : code.labelAt(statement.exit),
    })
    code.arrive(inner.entry)
  }
}

// The block and handler of a finalizer's range complete here.
function completeInto({ code }, { tail, continuation, entry }, exit) {
  code.place(tail)
  code.emit({ kind: 'handler-pop' })
  code.assignLiteral(continuation, code.labelAt(exit))
  code.emit({ kind: 'jump', target: code.labelAt(entry) })
}

function endFinalizer(lowering, { continuation, payload, throwPad, pads }) {
  const { code } = lowering
  code.emit({ kind: 'indirect-jump', source: continuation })
  code.place(throwPad)
  code.emit({ kind: 'throw', source: payload })
  for (const { label, ranges, final } of pads) {
    code.place(label)
    leave(lowering, ranges, final)
  }
}

// Where the range of the handler ends; an absent handler is a range of only its end.
const handlerEnd = ({ block, handler }) => handler?.end ?? block.end + 1

/** The end of a block, handler or finalizer. */
export function lowerRangeEnd(lowering, { end }) {
  const { code, control } = lowering
  const statement = control.tries.find((each) =>
    [each.block.end, handlerEnd(each), each.exit].includes(end),
  )
  const { exit } = statement
  const outer = rangeOf(lowering, statement.pc, 'finally')
  const inner = rangeOf(lowering, statement.pc, 'catch')
  if (end === statement.block.end) {
    if (!inner) return
    code.arrive(exit)
    code.emit({ kind: 'handler-pop' })
    code.emit({ kind: 'jump', target: outer?.tail ?? code.labelAt(exit) })
    code.stop()
  } else if (end === handlerEnd(statement)) {
    if (!inner && !outer) return
    code.arrive(exit)
    if (outer) completeInto(lowering, outer, exit)
    else code.emit({ kind: 'jump', target: code.labelAt(exit) })
    code.stop()
  } else if (outer) {
    endFinalizer(lowering, outer)
    code.stop()
  }
}

/** The store of the exception, which the setup already writes to the parameter. */
export function lowerCaught(lowering) {
  popTarget(lowering)
}
