// What the stages after the backend make of its program: variables under their names in the bytecode,
// `x++` where the bytecode updates x and nowhere else, and `for` clauses.
import { describe, expect, test } from 'vitest'
import * as t from '@babel/types'
import { generate } from '@babel/generator'
import { evaluatedFirst } from '../../../src/vm/cy-jsvmp/after/evaluated-first.js'
import { joinVariables } from '../../../src/vm/cy-jsvmp/after/variables.js'
import { restorePostfixUpdates } from '../../../src/vm/cy-jsvmp/after/postfix-updates.js'
import { restoreNames } from '../../../src/vm/cy-jsvmp/after/restore-names.js'
import { encodedCell, makeCell } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { parseScript } from './support/variants.js'

const decode = async (name) =>
  decodeEncoded(await encodedCell(makeCell(name, 'main_pro')))
const count = (source, matches) => {
  let found = 0
  t.traverseFast(parseScript(source), (node) => {
    if (matches(node)) found += 1
  })
  return found
}
const isUpdate = (node) => t.isUpdateExpression(node)

test('an addition of one to a string is no update', async () => {
  const { output } = await decode('string-additions')
  // Only `n++` of `mixed` is one, and its value is known.
  expect(count(output, isUpdate)).toBe(0)
})

test('updates in the places an expression has', async () => {
  const { source } = makeCell('differs-postfix-places', 'main_pro')
  const { output } = await decode('differs-postfix-places')
  // Those of `parameter` and `both` whose variable is not read again leave an addition.
  expect(count(output, isUpdate)).toBeGreaterThan(20)
  expect(count(source, isUpdate)).toBe(27)
  expect(output).toMatch(/while \(\w+\+\+ < 4\)/)
  expect(output).toMatch(/= (\w+)\+\+ \? \1\+\+ : \1--/)
  expect(output).toMatch(/\.l\[0\]\+\+/)
  expect(output).toMatch(/(\w+\.n\+\+) \|\| \1 && \1/)
  expect(output).toMatch(/for \((\w+) = 0; \1 < 3; \1\+\+\)/)
})

test('a variable is one variable, declared once, under its name', async () => {
  const { output, names } = await decode('postfix-values')
  const known = [...names.get(0).values()]
  const declared = []
  t.traverseFast(parseScript(output), (node) => {
    if (t.isVariableDeclarator(node)) declared.push(node.id.name)
  })
  expect(new Set(declared).size).toBe(declared.length)
  expect(declared.filter((name) => !known.includes(name))).toEqual([])
  expect(output).not.toMatch(/__recovered_r/)
})

test('a parameter that is written is not declared again', async () => {
  const { output } = await decode('differs-postfix-places')
  t.traverseFast(parseScript(output), (node) => {
    if (!t.isFunctionExpression(node)) return
    const [head] = node.body.body
    const declared = t.isVariableDeclaration(head)
      ? head.declarations.map(({ id }) => id.name)
      : []
    for (const { name } of node.params) expect(declared).not.toContain(name)
  })
})

test('a parameter keeps the name the encoder left it', async () => {
  const { output } = await decode('differs-default-parameters')
  expect(output).toMatch(/function \(\w+, b, c, \w+\)/)
})

test('a variable the bytecode also adds one to is not only updated', async () => {
  const { names, updates } = await decode('differs-mixed-steps')
  // For each function in order, whether its first and second variable and its properties are.
  const only = [...names].map(([id, own]) => {
    const [first, second] = [...own.values()].map((name) =>
      updates.variables.get(id).has(name),
    )
    return [first, second ?? null, updates.members.has(id)]
  })
  expect(only.slice(1)).toEqual([
    [false, null, false], // joined: p = p + 1; p++
    [false, null, false], // called: s; var s = String(1)
    [false, true, false], // other: z; var s = s + 1; z++
    [false, false, false], // chained: p = ++q; p++
    [false, false, false], // through: q = p + 1; p = q; p++
    [true, null, false], // steps: p = p + 2; p++
    [false, false, false], // named: p = p + one; p++
    [false, false, true], // stored: o.n = v; o.n++
    [false, null, false], // members: o.n = o.n + 1; o.k++
  ])
})

describe('a program as the backend writes it', () => {
  // `source` is one function's body. Its variables are the names of one or two letters; those that
  // start with t are the backend's own, and `n_2` is a second group of the register of `n`.
  const program = (source, more = '') => {
    const tree = parseScript(`(function (p) { ${source} });\n${more}`)
    const variables = new Map()
    const known = new Map()
    t.traverseFast(tree, (node) => {
      if (t.isFunction(node)) node.extra = { vmFunction: { functionId: 0 } }
      if (!t.isIdentifier(node) || !/^[a-z]\w?(_2)?$/.test(node.name)) return
      const [name] = node.name.split('_')
      if (!known.has(name)) known.set(name, known.size)
      const register = known.get(name)
      variables.set(node.name, { functionId: 0, register, web: 1 })
    })
    const named = [...known].filter(([name]) => !name.startsWith('t'))
    const names = new Map([[0, new Map(named.map(([n, r]) => [r, n]))]])
    return { tree, variables, names }
  }
  const body = (tree) =>
    generate(tree.program.body[0].expression.body, { compact: true }).code
  const restored = (source, { members = true, only = 'inopsx', more } = {}) => {
    const { tree, variables, names } = program(source, more)
    joinVariables({ tree, variables }, names)
    restorePostfixUpdates({ tree, variables }, names, {
      variables: new Map([[0, new Set(only)]]),
      members: new Set(members ? [0] : []),
    })
    return body(tree)
  }

  test('an update as a statement', () => {
    expect(restored('n = n + 1;')).toBe('{n++;}')
    expect(restored('n = n - 1;')).toBe('{n--;}')
    expect(restored('n; n = n + 1;')).toBe('{n++;}')
    expect(restored('o.k; o.k = o.k + 1;')).toBe('{o.k++;}')
    expect(restored('n = n + 2;')).toBe('{n=n+2;}')
    expect(restored('n = o + 1;')).toBe('{n=o+1;}')
    expect(restored('n = n + 1; n = n + 1;')).toBe('{n++;n++;}')
    expect(restored('f().k = f().k + 1;')).toBe('{f().k=f().k+1;}')
  })
  test('only what the bytecode updates', () => {
    expect(restored('n = n + 1;', { only: 'o' })).toBe('{n=n+1;}')
    expect(restored('o.k = o.k + 1;', { members: false })).toBe('{o.k=o.k+1;}')
    expect(restored('t1 = t1 + 1;')).toBe('{t1=t1+1;}')
  })
  test('the value of an update', () => {
    expect(restored('let t; t = n; n = n + 1; o = t;')).toBe('{o=n++;}')
    expect(restored('t = n; n = n + 1; return f(t);')).toBe('{return f(n++);}')
    expect(restored('t = n; n = n + 1; if (t) f();')).toBe('{if(n++)f();}')
    // Read twice, read later, or read after the variable.
    expect(restored('t = n; n = n + 1; o = t + t;')).toBe('{t=n++;o=t+t;}')
    expect(restored('t = n; n = n + 1; f(); o = t;')).toBe('{t=n++;f();o=t;}')
    expect(restored('t = n; n = n + 1; o = n + t;')).toBe('{t=n++;o=n+t;}')
    // Not read at all.
    expect(restored('let t; t = n; n = n + 1;')).toBe('{n++;}')
    // Where a loop reads it, that is every pass.
    expect(restored('t = n; n = n + 1; while (t) f();')).toBe(
      '{t=n++;while(t)f();}',
    )
  })
  test('code that could see the variable before the read', () => {
    const source = 't = n; n = n + 1; o = f() + t;'
    expect(restored(source)).toBe('{o=f()+n++;}')
    const more = '(function () { return n })'
    expect(restored(source, { more })).toBe('{t=n++;o=f()+t;}')
    const member = 't = o.k; o.k = o.k + 1; p = f() + t;'
    expect(restored(member)).toBe('{t=o.k++;p=f()+t;}')
  })
  test('a test or value that only looks like the read before an update', () => {
    expect(restored('if (n) f(); n = n + 1;')).toBe('{if(n)f();n++;}')
    expect(restored('return n = n + 1;')).toBe('{return n=n+1;}')
    expect(restored('o = (p, n = n + 1);')).toBe('{o=(p,n=n+1);}')
  })
  test('an update within an expression', () => {
    expect(restored('while (t = n, n = n + 1, t < 4) f();')).toBe(
      '{while(n++<4)f();}',
    )
    expect(restored('f((t = n, n = n + 1, t), o);')).toBe('{f(n++,o);}')
    expect(restored('while (p = 1, t = n, n = n + 1, t < 4) f();')).toBe(
      '{while(p=1,n++<4)f();}',
    )
  })
  test('the groups of one register', () => {
    expect(restored('let n, n_2; n = 1; f(n); n_2 = n + 1;')).toBe(
      '{let n;n=1;f(n);n++;}',
    )
    // Not a variable of the source: its groups are unrelated values.
    expect(restored('let t, t_2; t = 1; f(t); t_2 = 2; f(t_2);')).toBe(
      '{let t,t_2;t=1;f(t);t_2=2;f(t_2);}',
    )
    expect(restored('let p_2; p_2 = p - 1;')).toBe('{p--;}')
  })
  test('a name that cannot be declared is not restored', () => {
    const { tree, variables } = program('let i, n, s; i = n + s;')
    const names = new Map([
      [
        0,
        new Map([
          [0, 'fine'],
          [1, 'arguments'],
          [2, 'not-a-name'],
          [3, 'also'],
        ]),
      ],
    ])
    restoreNames({ tree, variables }, names)
    const written = [...variables].map(([name, { register }]) => [
      name,
      register,
    ])
    const by = Object.fromEntries(written.map(([name, r]) => [r, name]))
    const code = body(tree)
    expect(code).toContain(by[1])
    expect(code).toContain(by[2])
    expect(code).not.toMatch(/arguments|not-a-name/)
    expect(code).toContain('also')
  })
})

describe('where the value of an update is read', () => {
  // Whether `temporary` may become an update of `x` in the expression.
  const first = (source, isPrivate = true) => {
    const { expression } = parseScript(`(${source})`).program.body[0]
    const nodes = new Set()
    t.traverseFast(expression, (node) => {
      if (t.isIdentifier(node, { name: 'x' })) nodes.add(node)
    })
    const target = { private: isPrivate, nodes }
    return evaluatedFirst(expression, 'temporary', target)
  }
  test('nothing before it mentions the variable', () => {
    expect(first('f("a", temporary, x)')).toBe(true)
    expect(first('[y, temporary]')).toBe(true)
    expect(first('[x, temporary]')).toBe(false)
    expect(first('o[k] = temporary')).toBe(true)
    expect(first('o[x] = temporary')).toBe(false)
    expect(first('x = temporary')).toBe(true)
    expect(first('{ x: 1, k: temporary }')).toBe(true)
    expect(first('[o.x, temporary]')).toBe(true)
    expect(first('[o[x], temporary]')).toBe(false)
  })
  test('it is evaluated for certain', () => {
    expect(first('temporary && y')).toBe(true)
    expect(first('y && temporary')).toBe(false)
    expect(first('y ? temporary : 1')).toBe(false)
    expect(first('[y ? 1 : 2, temporary]')).toBe(true)
    expect(first('[y ? x : 2, temporary]')).toBe(false)
    expect(first('function () { return temporary }')).toBe(false)
    expect(first('y')).toBe(false)
  })
  test('no code before it can reach a variable other functions use', () => {
    expect(first('[f(), temporary]')).toBe(true)
    expect(first('[f(), temporary]', false)).toBe(false)
    expect(first('[o.k, temporary]', false)).toBe(false)
    expect(first('[y ? 1 : 2, temporary]', false)).toBe(false)
    expect(first('[y, 1, this, temporary]', false)).toBe(true)
    // `y = 1` and `y++` write a variable before it.
    expect(first('[y++, temporary]')).toBe(false)
  })
})
