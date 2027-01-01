import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { expect, test } from 'vitest'
import { encode } from '../../../scripts/cy-jsvmp-cells/encode.mjs'
import { decoderRoot, encoderRoot } from '../../../scripts/cy-jsvmp-cells/encoder.mjs'

const source = 'window.TEST_OUTPUT = 1 + 2'

test('a seed fixes the output of an edition that draws opcode numbers', async () => {
  const run = (seed) => encode({ source, edition: 'jiajianbian', seed })
  const [first, again, other] = await Promise.all([run(1), run(1), run(2)])
  expect(again).toBe(first)
  expect(other).not.toBe(first)
})

test('syntax the encoder skips is a failed encoding', async () => {
  const skipped = encode({ source: 'class A {}', edition: 'main_pro' })
  await expect(skipped).rejects.toThrow('skipped unsupported syntax')
})

test('a program the encoder crashes on is a failed encoding', async () => {
  const crashed = encode({ source: 'try {} catch {}', edition: 'main_pro' })
  await expect(crashed).rejects.toThrow('Encoder failed')
})

test('a run past its time limit is stopped', async () => {
  await expect(encode({ source, edition: 'main_pro' }, 1)).rejects.toThrow('timed out')
})

test('an encoding leaves the checkout clean', async () => {
  await encode({ source, edition: 'main_pro' })
  const status = ['status', '--porcelain']
  expect(execFileSync('git', status, { cwd: encoderRoot, encoding: 'utf8' })).toBe('')
})

test('skipping the settled passes of jiamian gives the text all passes give', () => {
  const preload = path.join(decoderRoot, 'scripts/cy-jsvmp-cells/skip-settled-passes.cjs')
  const program = `
    const { tosanyuan } = require(process.argv[1])
    let text = 'if (a) { if (b) { c() } else { d() } } else { if (e) { f() } else { g(); h() } }'
    for (let i = 0; i < 20; i++) text = tosanyuan(text)
    console.log(text)`
  const run = (...options) => {
    const args = [...options, '-e', program, path.join(encoderRoot, 'tool/tosanyuan.js')]
    return execFileSync(process.execPath, args, { encoding: 'utf8' })
  }
  const skipped = run('--require', preload)
  expect(skipped).toBe(run())
  expect(skipped).toContain('a?b?c():d():e?f():(g(),h())')
})
