// The js-confuser-vm decode's variables that still hold more than one web: each cell's encoding in
// the cell cache decoded by the standalone decoder, its output read by the fymodule web split
// (`splitTemporaryWebs`, which splits every variable no nested function reaches into one variable
// per web), whose census counts the variables it would split and the names it would make, and the
// functions it does not read, by refusal code. A variable a nested function reaches is not read. Static: nothing is run.
//   node scripts/jsconfuser-vm-webs.mjs [<cell cache>]
// The cache defaults to sandbox-tests/vm-cells/, one folder per cell holding its `encoded.js`, as
// the cell suites write it (a cell whose generation failed has none and is skipped).
import fs from 'node:fs'
import path from 'node:path'
import { parse } from '@babel/parser'
import { diagnoseStandalone } from '../src/vm/jsconfuser-vm/decode-standalone.js'
import { splitTemporaryWebs } from '../src/vm/fymodule/temporary-webs.js'

const cache = path.resolve(process.argv[2] ?? 'sandbox-tests/vm-cells')
const totals = {
  cells: 0,
  declined: 0,
  outputs: 0,
  variables: 0,
  webs: 0,
  refusals: {},
  cellsWithSplits: 0,
}
for (const entry of fs.readdirSync(cache).sort()) {
  const file = path.join(cache, entry, 'encoded.js')
  if (!fs.existsSync(file)) continue
  totals.cells++
  const record = diagnoseStandalone(fs.readFileSync(file, 'utf8'))
  if (!record.ok) {
    totals.declined++
    continue
  }
  const { output } = record.result
  totals.outputs++
  const census = splitTemporaryWebs(parse(output, { sourceType: 'script' }))
  totals.variables += census.variables
  totals.webs += census.webs
  for (const { code } of census.refusals)
    totals.refusals[code] = (totals.refusals[code] ?? 0) + 1
  if (census.variables) totals.cellsWithSplits++
}
console.log(JSON.stringify(totals, null, 2))
