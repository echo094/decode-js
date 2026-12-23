// The slot program's hoisted function declarations (`writeSlotProgram`): hand-written programs in
// the fymodule template's shape, each written in place and run against its original.
import { test, expect } from 'vitest'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { writeSlotProgram } from '../../../src/vm/fymodule/slot-program/program.js'
import { decoded, run, write } from './slot-program-harness.js'

test('a declaration naming no register stays as written, hoisted at its frame entry', () => {
  const code = decoded(`!function () {
  var l = [];
  l[0] = early(2);
  function early(x) { return x * 3; }
  RESULT = [l[0], early.name];
}();`)
  expect(code).toContain('function early(x)')
})

test('a declaration that is a frame is written back as a declaration of its closure', () => {
  const code = decoded(`!function () {
  var l = [];
  l[1] = 4;
  l[0] = twice(5);
  function twice(x) { return x * 2 + l[1]; }
  l[1] = 10;
  RESULT = [l[0], twice(1), typeof twice, twice.name, twice.length];
}();`)
  expect(code).toMatch(/function twice\(x\)/)
  expect(code).not.toMatch(/twice = function/)
  expect(code).not.toMatch(/var [^;]*\btwice\b/)
})

test('a frame declaration after one naming no register is written back too', () => {
  const code = decoded(`!function () {
  var l = [];
  l[1] = 4;
  function plain(x) { return x + 1; }
  function twice(x) { return x * 2 + l[1]; }
  RESULT = [plain(1), twice(2), twice.name];
}();`)
  expect(code).toMatch(/function plain\(x\)/)
  expect(code).toMatch(/function twice\(x\)/)
  expect(code).not.toMatch(/twice = function/)
})

test('an initializer naming no register stays its declarator where it stands', () => {
  const code = decoded(`!function () {
  var l = [], k = null, s = "a", n = l[0];
  if ("undefined" != typeof globalThis) k = globalThis;
  l[0] = s + 1;
  RESULT = [l[0], k === globalThis, n];
}();`)
  expect(code).toMatch(/var k = null;\s*var s = "a";\s*n = /)
  expect(code).not.toMatch(/^\s*[ks] = (null|"a");/m)
  // Each name declared once, as the source did: the head keeps only `n`.
  expect(code.match(/\bvar\b[^;]*\bk\b/g)).toHaveLength(1)
  expect(code.match(/\bvar\b[^;]*\bs\b/g)).toHaveLength(1)
  expect(code).toMatch(/var n;/)
})

test('the variables the backend writes for slots are marked, its temporaries and catch registers not; its caught error marked as its own', () => {
  // Slots 1 and 2 (registers 0 to 2), the catch register 3, and the temporary 4 holding the
  // update's numeric old value, read twice.
  const source = `!function () {
  var l = [];
  l[1] = Math.floor(2.5);
  var x = l[1]++;
  try { throw 3; } catch (e) { l[2] = e + 1; }
  RESULT = [x, l[1], l[2]];
}();`
  const ast = parse(source, { sourceType: 'script' })
  const { marks, variables } = writeSlotProgram(ast)
  const registers = { marked: [], unmarked: [] }
  t.traverseFast(ast, (node) => {
    if (!t.isVariableDeclarator(node) || !variables.has(node.id.name)) return
    const { register } = variables.get(node.id.name)
    registers[node.id.extra?.fymoduleSlot ? 'marked' : 'unmarked'].push(
      register,
    )
    // Every variable carries its register; a slot's also its slot mark.
    expect(node.id.extra.fymoduleRegister).toMatchObject({ frame: 0, register })
    if (node.id.extra?.fymoduleSlot)
      expect(node.id.extra.fymoduleSlot).toEqual(node.id.extra.fymoduleRegister)
  })
  expect(registers.marked.sort()).toEqual([1, 2])
  expect(registers.unmarked.sort()).toEqual([3, 4])
  expect(marks).toEqual({ slots: 2, temporaries: 2 })
  // The catch parameter the backend wrote names this run: marked as the slot program's.
  const caught = []
  t.traverseFast(ast, (node) => {
    if (t.isCatchClause(node)) caught.push(node.param.extra?.fymoduleCatch)
  })
  expect(caught).toEqual([{ frame: 0 }])
  expect(run(generate(ast).code)).toEqual(run(source))
})

test("a caught error another backend run wrote, in host code, is not marked as the slot program's", () => {
  // `helper` reads no slot, so it is host code the slot program copies; its catch parameter carries
  // another run's `vmCatch`, as an island program's would.
  const source = `!function () {
  var l = [];
  function helper() { try { throw 1; } catch (__recovered_error) { return __recovered_error + 1; } }
  l[0] = helper();
  RESULT = [l[0]];
}();`
  const ast = parse(source, { sourceType: 'script' })
  t.traverseFast(ast, (node) => {
    if (t.isCatchClause(node))
      node.param.extra = { vmCatch: { functionId: 0, run: {} } }
  })
  writeSlotProgram(ast)
  const caught = []
  t.traverseFast(ast, (node) => {
    if (t.isCatchClause(node)) caught.push(node.param.extra)
  })
  // Copied with its mark (a run's token kept), but not the slot program's.
  expect(caught).toHaveLength(1)
  expect(caught[0].vmCatch).toBeDefined()
  expect(caught[0].fymoduleCatch).toBeUndefined()
  expect(run(generate(ast).code)).toEqual(run(source))
})

test('a frame written from a named function expression keeps its name: its own reads and its name', () => {
  const source =
    '!function(){var l=[];' +
    'l[5]=function Mn(a){var v=[];v[0]=a;return v[0]>0?Mn(v[0]-1)+1:0};' +
    'RESULT=[(0,l[5])(3),l[5].name]}();'
  const { ok, result, code } = write(source)
  expect(ok).toBe(true)
  expect(result.named).toBe(1)
  expect(code).toMatch(/= function Mn\(/)
  expect(run(code)).toEqual([3, 'Mn'])
})
