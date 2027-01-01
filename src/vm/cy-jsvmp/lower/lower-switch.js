import { decline } from '../refusal/refusal.js'
import { Register } from './function-code.js'

/**
 * A `switch`: its value, the test of every case and the length to every body are on the stack. The
 * source compares after computing each test, so each test's code is followed by its comparison. The
 * test `null` stands for `default`, and the last one for no match.
 */
export function lowerSwitch({ code, control }, { pc, operands: [count] }) {
  const { starts, exit } = control.switches.find((each) => each.pc === pc)
  for (let i = 0; i < count; i++)
    code.popConstant('unread-switch', `The switch at ${pc} has no bodies`)
  const tests = Array.from({ length: count }, () => code.pop()).reverse()
  const value = code.pop()
  const isNull = ({ constant }) => constant?.value === null
  const defaults = tests.filter(isNull).length - 1
  if (!isNull(tests.at(-1)) || defaults > 1)
    decline('unread-switch', `The switch at ${pc} does not end or default once`)
  const codes = tests.map(({ start }, index) =>
    code.items.slice(start, tests[index + 1]?.start),
  )
  code.items.length = tests[0].start
  let otherwise = exit
  tests.forEach((test, index) => {
    const target = starts[index]
    code.arrive(target)
    if (isNull(test)) {
      if (index < count - 1) otherwise = target
      return
    }
    code.items.push(...codes[index])
    const matches = new Register({ slot: test.top + 1 })
    const operands = { left: value.register, right: test.register }
    code.assign(matches, { kind: 'binary', operator: '===', ...operands })
    code.emit({
      kind: 'branch',
      condition: matches,
      when: 'true',
      target: code.labelAt(target),
    })
  })
  code.emit({ kind: 'jump', target: code.labelAt(otherwise) })
  code.stop()
}
