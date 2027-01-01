import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const decoderRoot = fileURLToPath(new URL('../../', import.meta.url))
export const PIN = '0f9c3d2c57be58d195597834e853c2f9d9d4f422'
const REPOSITORY = 'https://github.com/2833844911/cy_jsvmp.git'

// The encoder checkout the cells are encoded with. CY_JSVMP_ENCODER names an existing checkout;
// otherwise one is cloned into the ignored sandbox-tests/ workspace. The encoder tracks its own
// node_modules, so a checkout at PIN is complete and nothing is installed.
export const encoderRoot = process.env.CY_JSVMP_ENCODER
  ? path.resolve(process.env.CY_JSVMP_ENCODER)
  : path.join(decoderRoot, 'sandbox-tests/cy-jsvmp')

// The checkout must be the pinned commit with a clean worktree.
export function ensureEncoder() {
  if (!process.env.CY_JSVMP_ENCODER && !fs.existsSync(encoderRoot)) {
    execFileSync('git', ['clone', '-q', '--no-checkout', REPOSITORY, encoderRoot])
    execFileSync('git', ['checkout', '-q', '--detach', PIN], { cwd: encoderRoot })
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd: encoderRoot, encoding: 'utf8' }).trim()
  if (git('rev-parse', 'HEAD') !== PIN)
    throw new Error(`Encoder checkout ${encoderRoot} is not at ${PIN}`)
  if (git('status', '--porcelain'))
    throw new Error(`Encoder checkout ${encoderRoot} is not clean`)
}
