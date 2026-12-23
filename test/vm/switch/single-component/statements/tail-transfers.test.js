// A transfer that ends the statement it targets is not written.
import { test, expect } from 'vitest'
import { emitVmSwitchProgram } from '../../../../../src/vm/switch/to-source.js'
import { casesOf, runRoutes, runSource } from '../models.js'

test('a global read whose arms only continue the loop stays, since it may throw', () => {
  // `while (B) { if (A) continue; }`: both arms end the body.
  const { output } = emitVmSwitchProgram(
    casesOf(
      [
        { kind: 'global-read', destination: 0, name: 'B' },
        { kind: 'branch', condition: 0, when: 'false', target: 6 },
        { kind: 'global-read', destination: 1, name: 'A' },
        { kind: 'branch', condition: 1, when: 'false', target: 5 },
        { kind: 'jump', target: 0 },
        { kind: 'jump', target: 0 },
        { kind: 'return', source: 0 },
      ],
      2,
    ),
  )
  let turns = 2
  const host = () => ({
    get B() {
      return turns-- > 0
    },
  })
  expect(() => runSource(output, host())).toThrow('A is not defined')
})

// The program's `name = literal`, through register `via`.
const write = (via) => (name, literal) => [
  {
    kind: 'assign',
    destination: via,
    value: { kind: 'literal', value: literal },
  },
  { kind: 'global-write', name, source: via },
]
const breaksOf = (output) =>
  (output.match(/break __recovered_block_/g) ?? []).length
const labelsOf = (output) =>
  (output.match(/__recovered_block_\w+: \{/g) ?? []).length

test('a labeled block keeps the break code follows and drops those that end it', () => {
  // `L: { if (A) { if (X) { R3 = 'three'; break L; } } R2 = 'two'; if (Y) { R1 = 'one'; break L; }
  // R4 = 'four'; break L; } R0 = 'zero';`
  const set = write(3)
  const { output } = emitVmSwitchProgram(
    casesOf(
      [
        { kind: 'global-read', destination: 0, name: 'A' },
        { kind: 'global-read', destination: 1, name: 'X' },
        { kind: 'global-read', destination: 2, name: 'Y' },
        { kind: 'branch', condition: 0, when: 'false', target: 8 },
        { kind: 'branch', condition: 1, when: 'false', target: 8 },
        ...set('R3', 'three'),
        { kind: 'jump', target: 17 },
        ...set('R2', 'two'),
        { kind: 'branch', condition: 2, when: 'false', target: 14 },
        ...set('R1', 'one'),
        { kind: 'jump', target: 17 },
        ...set('R4', 'four'),
        { kind: 'jump', target: 17 },
        ...set('R0', 'zero'),
        { kind: 'return', source: 3 },
      ],
      4,
    ),
  )
  expect([labelsOf(output), breaksOf(output)]).toEqual([1, 1])
  runRoutes(
    output,
    ['R3', 'R2', 'R1', 'R4', 'R0'],
    [
      [{ A: 1, X: 1, Y: 0 }, ['R3', 'R0']],
      [{ A: 1, X: 0, Y: 1 }, ['R2', 'R1', 'R0']],
      [{ A: 0, X: 1, Y: 0 }, ['R2', 'R4', 'R0']],
    ],
  )
})
