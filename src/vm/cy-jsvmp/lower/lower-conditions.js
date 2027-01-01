import { Label } from './function-code.js'

// `if`, `?:`, `&&` and `||`: a test and one or two arms that end at one place. Where every way there
// leaves a value, the arms write it to a register of the condition's own, which is then moved to the
// stack: a condition inside another one's arm is then written like any other value.

/**
 * `&&` and `||`: the value on top stays when the jump is taken; on the other path the right side
 * takes its place.
 */
export function lowerLogical({ code, closing }, { operation }, end) {
  const left = code.producedTop()
  const stack = [...code.stack]
  const test = code.emit({
    kind: 'branch',
    condition: left.register,
    when: String(operation.when),
    target: code.labelAt(end),
  })
  code.stack.pop()
  const { start } = left
  const { live, settled } = code
  addClosing(closing, end, { test, start, stack, live, settled })
}

/** The test of an `if` or `?:` whose else arm, which the compiler writes first, ends at `skip`. */
export function lowerIf({ code, ifs }, condition, target, skip) {
  const test = code.emit({
    kind: 'branch',
    condition: condition.register,
    when: 'true',
    target: code.labelAt(target),
  })
  ifs.set(skip, { test, start: condition.start })
}

/** The jump from the else arm over the other one. */
export function lowerElseEnd({ code, ifs, closing }, { pc }, end) {
  const { test, start } = ifs.get(pc)
  if (code.stack.length) code.producedTop()
  const stack = [...code.stack]
  const jump = code.emit({ kind: 'jump', target: code.labelAt(end) })
  const { live, settled } = code
  addClosing(closing, end, { test, jump, start, stack, live, settled })
}

function addClosing(closing, end, condition) {
  if (!closing.has(end)) closing.set(end, [])
  closing.get(end).push(condition)
}

// Puts the arms of an `if` in the source's order. Its last arm ends at the end of the code.
function exchangeArms(items, { test, jump }, end) {
  const from = items.indexOf(test) + 1
  const middle = items.indexOf(jump)
  const otherwise = items.slice(from, middle)
  const then = items.slice(middle + 1)
  items.length = from
  items.push(...then)
  test.operation.when = 'false'
  test.operation.target = new Label()
  jump.operation.target = end
  items.push(jump, { label: test.operation.target }, ...otherwise)
}

// Whether both ways to the end leave one value of their own on the same stack.
function leavesValue(code, { stack }) {
  const last = stack.length - 1
  return (
    code.live &&
    stack.length > 0 &&
    code.stack.length === stack.length &&
    stack.every(
      (entry, index) => (entry === code.stack[index]) !== (index === last),
    )
  )
}

function closeValue({ code }, condition) {
  const { test, jump, start, stack } = condition
  const last = code.producedTop()
  const end = new Label()
  if (jump) exchangeArms(code.items, condition, end)
  else test.operation.target = end
  code.place(end)
  const register = code.ownRegister([stack.at(-1), last])
  code.stack.pop()
  code.pushValue({ kind: 'register', index: register }, start)
}

/** Closes every condition that ends at `end`, the inner ones first. */
export function closeConditions(lowering, end) {
  const { code, closing } = lowering
  const ended = (closing.get(end) ?? []).map((condition) => ({
    condition,
    from: code.items.indexOf(condition.test),
  }))
  ended.sort((left, right) => right.from - left.from)
  for (const { condition } of ended) {
    if (leavesValue(code, condition)) closeValue(lowering, condition)
    else {
      if (condition.jump) exchangeArms(code.items, condition, code.labelAt(end))
      code.arrive(end, condition)
    }
  }
}
