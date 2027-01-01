// The entry a user runs: `-t cy-jsvmp`.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'
import { decoderRoot } from '../../../scripts/cy-jsvmp-cells/encoder.mjs'
import { decodeCyJsvmp } from '../../../src/vm/cy-jsvmp/decode.js'
import { encodedCell, makeCell } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'

const directory = fs.mkdtempSync(path.join(tmpdir(), 'cy-jsvmp-cli-'))
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }))

function runCli(source) {
  const input = path.join(directory, 'input.js')
  const output = path.join(directory, 'output.js')
  fs.writeFileSync(input, source)
  const args = ['src/main.js', '-t', 'cy-jsvmp', '-i', input, '-o', output]
  const options = { cwd: decoderRoot, encoding: 'utf8' }
  const { status, stderr } = spawnSync(process.execPath, args, options)
  return { status, stderr, output: fs.readFileSync(output, 'utf8') }
}

test('an encoded program is written decoded', async () => {
  const encoded = await encodedCell(makeCell('program-md5', 'main_pro'))
  const { status, stderr, output } = runCli(encoded)
  expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
  expect(output).toBe(decodeEncoded(encoded).output)
})

test('a program that is refused is written unchanged, with the reason', async () => {
  const cell = makeCell('differs-shared-nested', 'main_pro')
  const encoded = await encodedCell(cell)
  const { status, stderr, output } = runCli(encoded)
  expect(status).toBe(0)
  expect(stderr).toMatch(/cy-jsvmp: not decoded \(shared-code\)/)
  expect(output).toBe(encoded)
})

test('the refusals a caller gets as records', () => {
  const codeOf = (source) => decodeCyJsvmp(source).diagnostic.code
  expect(codeOf('var a = 1')).toBe('not-cy-jsvmp')
  expect(codeOf('var a = ;')).toBe('not-cy-jsvmp')
})
