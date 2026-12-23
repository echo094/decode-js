// The fymodule entry: the plugin returns the frontend's decode of its input, as a program that runs
// as the original does.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { scriptTimeout } from '../../helper.js'
import PluginFymodule from '../../../src/plugin/fymodule.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'

const source = `
var Yl = Function.prototype.call, n = Yl.bind(Yl);
function sign(x) {
  var out;
  for (var S = 0; void 0 !== S;) {
    var T = 1 & S;
    switch (T) {
      case 0:
        n(function () {
          out = x < 0 ? "negative" : "other", S = x > 0 ? 1 : void 0;
        }, this);
        break;
      case 1:
        out = "positive", S = void 0;
        break;
    }
  }
  return out;
}`

const run = (code) => {
  const context = { RESULT: undefined }
  runInNewContext(`${code}\nRESULT = [sign(2), sign(-2), sign(0)];`, context, {
    timeout: scriptTimeout,
  })
  return context.RESULT
}

test('the fymodule entry is the frontend decode of its input', () => {
  const decoded = PluginFymodule(source)
  expect(decoded).toBe(decodeFymodule(source).code)
  expect(decoded).not.toMatch(/switch|n\(function/)
  expect(run(decoded)).toEqual(run(source))
})
