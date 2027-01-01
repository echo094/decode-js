// The corpus the cy-jsvmp decoder is judged on: each program is encoded by the pinned encoder and
// run beside its source. An ordinary program must behave as its source, so a decode has one right
// answer. A differs-* program must depart from it in the recorded way, so a decode may match either.
import { describe, expect, test } from 'vitest'
import { runOracle } from '../jsconfuser-vm/support/oracle-runner.js'
import { encodedCell, makeCell, sourceNames } from './support/cells.js'
import { differences } from './support/differences.js'

const run = (program) => runOracle(program, {}, { ordinaryGlobal: true })

test('every differs-* program has a recorded difference and no other program has one', () => {
  expect(sourceNames.filter((name) => name.startsWith('differs-'))).toEqual(
    Object.keys(differences).sort(),
  )
})

describe.concurrent('main_pro', () => {
  for (const name of sourceNames) {
    const difference = differences[name]
    const title = difference
      ? `${name} departs from its source: ${difference.why}`
      : `${name} behaves as its source`
    test(title, async () => {
      const cell = makeCell(name, 'main_pro')
      const encoded = run(await encodedCell(cell))
      const source = run(cell.source)
      expect(source.ok).toBe(true)
      if (!difference) return expect(encoded).toEqual(source)
      expect(encoded).toEqual(
        difference.thrown
          ? { ok: false, thrown: difference.thrown }
          : { ok: true, value: difference.encoded },
      )
      expect(encoded).not.toEqual(source)
    })
  }
})
