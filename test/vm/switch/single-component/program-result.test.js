// The program driver's result beside its text: the root function node in its tree, and each
// variable the rendering declares with its function and register. The model is built by hand, off
// any frontend's input path; the declared variables are read back from a fresh parse of the
// output by Babel's scopes, not from the backend's names.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import traverse from '@babel/traverse'
import { emitVmSwitchProgram } from '../../../../src/vm/switch/to-source.js'
import { emitRun } from './models.js'

// root: R0 = closure 1; R1 = 2; R2 = 3; R3 = R0(R1, R2); RESULT = R3; return R3
// function 1 (R0, R1): R2 = R0 + R1; R3 = R2 * R2; return R3 + R2
const literal = (destination, value) => ({
  kind: 'assign',
  destination,
  value: { kind: 'literal', value },
})
const binary = (destination, operator, left, right) => ({
  kind: 'assign',
  destination,
  value: { kind: 'binary', operator, left, right },
})
const cases = (entries) =>
  entries.map(([pc, operation]) => ({ pc, nextPc: pc + 1, operation }))
const model = {
  schemaVersion: 'decode-js-vm-switch.v2',
  storage: {
    kind: 'register-machine',
    functions: [
      { id: 0, registerCount: 4, captureCount: 0 },
      { id: 1, registerCount: 5, captureCount: 0 },
    ],
  },
  functions: {
    functions: [
      {
        id: 0,
        startPc: 0,
        regCount: 4,
        paramCount: 0,
        captureCount: 0,
        hasRest: false,
      },
      {
        id: 1,
        startPc: 20,
        regCount: 5,
        paramCount: 2,
        captureCount: 0,
        hasRest: false,
      },
    ],
  },
  instructionsByFunction: new Map([
    [
      0,
      cases([
        [0, { kind: 'closure', destination: 0, entry: 20, captures: [] }],
        [1, literal(1, 2)],
        [2, literal(2, 3)],
        [
          3,
          {
            kind: 'call',
            mode: 'apply',
            destination: 3,
            callee: 0,
            receiver: { kind: 'none' },
            arguments: { kind: 'fixed', registers: [1, 2] },
          },
        ],
        [4, { kind: 'global-write', name: 'RESULT', source: 3 }],
        [5, { kind: 'return', source: 3 }],
      ]),
    ],
    [
      1,
      cases([
        [20, binary(2, '+', 0, 1)],
        [21, binary(3, '*', 2, 2)],
        [22, binary(4, '+', 3, 2)],
        [23, { kind: 'return', source: 4 }],
      ]),
    ],
  ]),
  instructionCount: 10,
}

// Every binding the output declares inside the program, by name, with the function node holding
// it (its root declaration's or a function expression's).
function declaredBindings(output) {
  const found = new Map()
  traverse(parse(output), {
    Function(path) {
      for (const [name, binding] of Object.entries(path.scope.bindings))
        if (binding.kind === 'let' || binding.kind === 'param')
          found.set(name, path.node)
    },
  })
  return found
}

test('the program driver returns its root function node, in its tree', () => {
  const { tree, root } = emitVmSwitchProgram(model)
  const [statement] = tree.program.body
  expect(statement.expression.callee.body.body).toContain(root)
  expect(root.type).toBe('FunctionDeclaration')
})

test('the program driver returns each declared variable with its function, register and web', () => {
  const { output, variables } = emitVmSwitchProgram(model)
  expect(emitRun(model).result).toBe(30)
  const declared = declaredBindings(output)
  expect([...variables.keys()].sort()).toEqual([...declared.keys()].sort())
  expect(variables.size).toBeGreaterThan(0)
  for (const [name, { functionId, register, web }] of variables) {
    const node = declared.get(name)
    expect(node.type).toBe(
      functionId === 0 ? 'FunctionDeclaration' : 'FunctionExpression',
    )
    const base = `__recovered_r_${functionId}_${register}`
    expect(name).toBe(web === 1 ? base : `${base}_${web}`)
  }
  expect([...variables.values()]).toContainEqual({
    functionId: 1,
    register: 0,
    web: 1,
  })
})

test('each function the driver writes names its function in its mark, the placed copy too', () => {
  const { tree, root } = emitVmSwitchProgram(model)
  const marked = []
  traverse(tree, {
    Function(path) {
      if (path.node.extra?.vmFunction)
        marked.push([path.node.type, path.node.extra.vmFunction.functionId])
    },
  })
  expect(root.extra.vmFunction).toEqual({ functionId: 0 })
  expect(marked).toEqual([
    ['FunctionDeclaration', 0],
    ['FunctionExpression', 1],
  ])
})
