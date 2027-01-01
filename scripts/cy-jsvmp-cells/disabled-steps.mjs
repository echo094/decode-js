import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { minify } from 'uglify-js'
import { encoderRoot } from './encoder.mjs'
import { runScript } from './encode.mjs'

// The encoder's repository holds interpreter steps that no edition runs: filler in every handler, the
// lines commented out in tool/gooutmvp.js, and hoisted numbers, tool/pswitch.js. Comments at the end of
// jiamian.js give the order: minify, pswitch, minify with short names, jsdebugger. This runs them on a
// copy of the scripts, changed below; the checkout is only read.

const replaceOnce = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error(`Expected once in the encoder: ${from}`)
  return text.replace(from, () => to)
}

// The filler: a copy of another operation whose stack calls all go to the method that changes nothing.
function enableFiller(text) {
  const enabled = text.replace(/\/\/ ((?:let )?code = )/g, '$1')
  return replaceOnce(enabled, 'dat += "\\n";', 'dat += code + "\\n";')
}

// The call marks the function whose numbers pswitch.js hoists, and jiamian.js removes it.
const keepMarker = (text) => replaceOnce(text, `.replace('Cbb([],[]);','')`, '')

// pswitch.js can also shift each hoisted number by statements that test the browser. Its first test is
// always true, which turns that off; this makes it false for about `share` of the numbers.
const shiftNumbers = (text, share) =>
  replaceOnce(text, 'Math.random() * 10 < 98', `Math.random() >= ${share}`)

function minified(text, options) {
  const { code, error } = minify(text, { compress: false, ...options })
  if (error) throw error
  return code
}

/**
 * An interpreter made with the disabled steps, as the two files jiajianbian.js reads: `gujia.js`, the
 * interpreter, and `df.json`, the 30 numbers of each operation. `shifted` is the share of hoisted
 * numbers that are shifted.
 */
export async function makeInterpreter({ seed = 0, shifted = 0 } = {}, timeoutMs = 300000) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cy-jsvmp-steps-'))
  const at = (name) => path.join(cwd, name)
  const change = (name, edit) => fs.writeFileSync(at(name), edit(fs.readFileSync(at(name), 'utf8')))
  const run = (script) => runScript(at(script), seed, cwd, timeoutMs)
  try {
    for (const name of ['src', 'dist', 'outsrc']) fs.mkdirSync(at(name))
    for (const name of ['tool', 'jiamian.js'])
      fs.cpSync(path.join(encoderRoot, name), at(name), { recursive: true })
    fs.symlinkSync(path.join(encoderRoot, 'node_modules'), at('node_modules'), 'dir')
    change('tool/gooutmvp.js', enableFiller)
    change('tool/tosanyuan.js', keepMarker)
    if (shifted) change('tool/pswitch.js', (text) => shiftNumbers(text, shifted))

    fs.writeFileSync(at('src/t3.js'), 'x = 1')
    await run('jiamian.js')
    // The interpreter alone, without the program's pool and table before it.
    const emitted = fs.readFileSync(at('outsrc/out.js'), 'utf8')
    const interpreter = emitted.slice(emitted.indexOf('function cshduei'))
    fs.writeFileSync(at('outsrc/out3.js'), minified(interpreter, { mangle: false }))
    await run('tool/pswitch.js')
    // pswitch.js puts a list and a reader in front that nothing uses.
    change('outsrc/out2.js', (text) =>
      minified(text.slice(text.indexOf('function cshduei')), { mangle: true }),
    )
    await run('tool/jsdebugger.js')
    return {
      'gujia.js': fs.readFileSync(at('outsrc/out4.js'), 'utf8'),
      'df.json': fs.readFileSync(at('dist/jiamain.json'), 'utf8'),
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}
