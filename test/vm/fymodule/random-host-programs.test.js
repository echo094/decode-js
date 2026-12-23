// Random host programs, each decoded and run against its original: the combinations of forms the
// hand-written tests of the host stages do not try. A failure names its seeds;
// `randomHostProgram(seed)` is the program to reduce to a test of the rule that broke.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { randomHostProgram } from './random-host-program.js'

const run = (source) => {
  const context = { RESULT: undefined }
  runInNewContext(source, context, { timeout: scriptTimeout })
  return JSON.stringify(context.RESULT)
}

const outcome = (source) => {
  try {
    return run(decodeFymodule(source).code)
  } catch (error) {
    return error.message
  }
}

test('random host programs run as their originals', () => {
  const wrong = []
  for (let seed = 1; seed <= 500; seed++) {
    const source = randomHostProgram(seed)
    if (outcome(source) !== run(source)) wrong.push(seed)
  }
  expect(wrong).toEqual([])
})
