import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { encoderRoot } from './encoder.mjs'

const preloads = ['./seed-random.cjs', './skip-settled-passes.cjs'].map((name) =>
  fileURLToPath(new URL(name, import.meta.url)),
)

// The encoder's entry scripts: each is one edition.
export const EDITIONS = Object.freeze(['main_pro', 'jiamian', 'jiajianbian'])

// Runs one of the encoder's scripts in `cwd` and returns what it printed.
export async function runScript(script, seed, cwd, timeoutMs) {
  const args = preloads.flatMap((file) => ['--require', file])
  args.push(script)
  const env = { ...process.env, CY_JSVMP_SEED: String(seed) }
  const limits = { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 2 ** 26 }
  const { error, stdout, stderr } = await new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, env, ...limits }, (error, stdout, stderr) =>
      resolve({ error, stdout, stderr }),
    )
  })
  if (error?.killed) throw new Error(`Encoder timed out after ${timeoutMs} ms`)
  if (error) throw new Error(`Encoder failed: ${stderr.slice(-1000)}`)
  return stdout
}

// Encodes one program with one edition and returns the emitted text. The scripts have fixed paths
// (src/t3.js in, outsrc/out.js out) relative to the current directory, so each run gets a directory
// of its own and the checkout stays clean. The encoder only prints a message for syntax it does not
// know and emits a program without it; that is a failure here. `interpreter` holds the files
// jiajianbian.js reads its interpreter from, by name, in place of the encoder's own.
export async function encode({ source, edition, seed = 0, interpreter }, timeoutMs = 300000) {
  if (!EDITIONS.includes(edition)) throw new Error(`Unknown edition ${edition}`)
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cy-jsvmp-'))
  try {
    for (const name of ['src', 'dist', 'outsrc']) fs.mkdirSync(path.join(cwd, name))
    // What an edition reads relative to the current directory; it only writes to the other folders.
    const link = (name) =>
      fs.symlinkSync(path.join(encoderRoot, name), path.join(cwd, name), 'dir')
    link('tool')
    if (interpreter) {
      fs.mkdirSync(path.join(cwd, 'jiaquban'))
      for (const [name, text] of Object.entries(interpreter))
        fs.writeFileSync(path.join(cwd, 'jiaquban', name), text)
    } else link('jiaquban')
    fs.writeFileSync(path.join(cwd, 'src/t3.js'), source)
    const script = path.join(encoderRoot, `${edition}.js`)
    const stdout = await runScript(script, seed, cwd, timeoutMs)
    if (stdout.includes('is not jiex'))
      throw new Error(`Encoder skipped unsupported syntax: ${stdout.slice(0, 1000)}`)
    return fs.readFileSync(path.join(cwd, 'outsrc/out.js'), 'utf8')
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
}
