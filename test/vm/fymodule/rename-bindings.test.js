// The bindings the island programs declare, renamed out of the backend's namespace after the
// programs are written in place: hand-built trees whose recorded program nodes select the
// bindings, and a template island decoded with `decodeFymodule` and run against its original.
import { test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import * as t from '@babel/types'
import { scriptTimeout } from '../../helper.js'
import { decodeFymodule } from '../../../src/vm/fymodule/decode.js'
import { renameIslandBindings } from '../../../src/vm/fymodule/islands/rename-bindings.js'
import { handlers, program } from './island-template.js'

// Parses `source`; each statement list after a `// program` comment's statement is that
// statement, recorded as one program's node.
const tree = (source) => {
  const ast = parse(source, { sourceType: 'script' })
  const programs = []
  t.traverseFast(ast, (node) => {
    if (node.leadingComments?.some((c) => c.value.trim() === 'program'))
      programs.push({ call: node })
  })
  return { ast, programs }
}

const renamed = (source) => {
  const { ast, programs } = tree(source)
  const census = renameIslandBindings(ast, programs)
  return { code: generate(ast, { comments: false }).code, census }
}

test("a program's registers, parameters, function names and catch parameters lose the prefix", () => {
  const { code, census } = renamed(`
    function host(x) {
      // program
      {
        let __recovered_r_2_6 = x, __recovered_r_2_7;
        __recovered_r_2_7 = function (__recovered_r_4_0) { return __recovered_r_4_0 + __recovered_r_2_6; };
        function __recovered_function_3() {}
        try { __recovered_r_2_7(1); } catch (__recovered_error) { __recovered_function_3(); }
      }
    }`)
  expect(census).toEqual({ renamed: 5 })
  expect(code).not.toContain('__recovered_')
  expect(code).toContain('let r_2_6 = x,\n      r_2_7;')
  expect(code).toContain('function (r_4_0) {\n      return r_4_0 + r_2_6;')
  expect(code).toContain('function function_3() {}')
  expect(code).toContain('catch (error) {\n      function_3();')
})

test('a name used anywhere in the file takes the first free suffix', () => {
  const { code, census } = renamed(`
    var r_2_6 = 1, error = 2, o = { r_2_6_2: 3 };
    // program
    { let __recovered_r_2_6 = r_2_6; o.a = __recovered_r_2_6; }
    // program
    { let __recovered_r_2_6 = error; try { o.b = __recovered_r_2_6; } catch (__recovered_error) {} }`)
  expect(census).toEqual({ renamed: 3 })
  expect(code).toContain('let r_2_6_3 = r_2_6;\n  o.a = r_2_6_3;')
  expect(code).toContain('let r_2_6_4 = error;')
  expect(code).toContain('o.b = r_2_6_4;')
  expect(code).toContain('catch (error_2) {}')
})

test('a binding no recorded program declares keeps its name, whatever its prefix', () => {
  // The region's register is the backend's too, but no island program made it; the program's
  // binding outside the backend's namespace has nothing to drop.
  const { code, census } = renamed(`
    { let __recovered_r_0_0 = 1; f(__recovered_r_0_0); }
    // program
    { let kept = 2, __recovered_r_2_0 = kept; f(__recovered_r_2_0); }`)
  expect(census).toEqual({ renamed: 1 })
  expect(code).toContain('let __recovered_r_0_0 = 1;')
  expect(code).toContain('let kept = 2,\n    r_2_0 = kept;')
})

test('a renamed register keeps every reference, the shadowed outer name untouched', () => {
  // The program's function shadows the register: its own binding is renamed by its own scope.
  const { code } = renamed(`
    var r_2_1;
    // program
    { let __recovered_r_2_1 = 1;
      (function (__recovered_r_2_1) { return __recovered_r_2_1; })(__recovered_r_2_1); }`)
  expect(code).toContain('let r_2_1_2 = 1;')
  expect(code).toContain(
    'function (r_2_1_3) {\n    return r_2_1_3;\n  })(r_2_1_2);',
  )
})

test('a program written in place is selected by its recorded node, now detached', () => {
  // As `inlineIslandPrograms` does: the program's statements move into the host, the
  // recorded call node leaves the tree, still holding them.
  const ast = parse(`
    function host() {
      (function () { if (a) { let __recovered_r_2_6 = a(); b(__recovered_r_2_6, __recovered_r_2_6); } })();
    }`)
  const [host] = ast.program.body
  const [statement] = host.body.body
  const call = statement.expression
  host.body.body = call.callee.body.body
  const census = renameIslandBindings(ast, [{ call }])
  expect(census).toEqual({ renamed: 1 })
  expect(generate(ast).code).toContain('let r_2_6 = a();\n    b(r_2_6, r_2_6);')
})

test('the registers and root function of a program kept as a call are renamed', () => {
  const hostHandlers = {
    ...handlers,
    argument: '(i = r)[f = C] = v[A];',
    jump: '(i = v[A])[f = B] = r[C];',
  }
  const source = program({
    words: [
      ...[9, 1, 0, 0], // 0  R0 = v[1]
      ...[2, 0, 0, 0], // 1  v[0] = R0
      ...[2, 2, 0, 0], // 2  v[2] = R0
      ...[0, 7, 0, 1], // 3  R1 = 7
      ...[4, 1, 0, 0], // 4  return R1
    ],
    extra: 'v[1] = "x";',
    handlers: hostHandlers,
  })
  const { code, census } = decodeFymodule(source)
  // Its register's `let` at the root's top keeps the program a call.
  expect(census.programs).toEqual({ inlined: 0, kept: 1 })
  expect(census.islandNames).toEqual({ renamed: 2 })
  expect(code).not.toContain('__recovered_')
  expect(code).toMatch(/function function_0\(\) \{\s+let r_0_1;/)
  expect(code).toMatch(/function_0\(\);\s+\}\(\);/)
  const run = (text) => {
    const context = { RESULT: undefined }
    runInNewContext(text, context, { timeout: scriptTimeout })
    return JSON.parse(JSON.stringify(context.RESULT))
  }
  expect(run(code)).toEqual(run(source))
})
