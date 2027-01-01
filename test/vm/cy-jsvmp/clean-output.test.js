// The last stage: what the backend's own form leaves in a program is gone, and nothing else is. Whole
// programs of the corpus run in lower-program.test.js.
import { describe, expect, test } from 'vitest'
import * as t from '@babel/types'
import { generate } from '@babel/generator'
import { cleanOutput } from '../../../src/vm/cy-jsvmp/after/clean-output.js'
import { encodedCell, makeCell, sourceNames } from './support/cells.js'
import { decodeEncoded } from './support/decode.js'
import { parseScript } from './support/variants.js'

// `source` is the root's body as the backend writes it. The variables `r` with a number have no name
// in the bytecode.
const cleaned = (source, helper = '') => {
  const tree = parseScript(
    `(function () { ${helper} function root() { ${source} } root(); })();`,
  )
  const root = tree.program.body[0].expression.callee.body.body.find(
    (node) => node.id?.name === 'root',
  )
  const variables = new Map()
  t.traverseFast(tree, (node) => {
    if (t.isIdentifier(node) && /^r\d$/.test(node.name))
      variables.set(node.name, { functionId: 0, register: node.name })
  })
  cleanOutput({ tree, root, variables }, new Map([[0, new Map()]]))
  const { code } = generate(tree, { compact: true })
  parseScript(code)
  return code
}

test('no program keeps the form of the backend', async () => {
  for (const name of sourceNames.filter((n) => n !== 'differs-shared-nested')) {
    const encoded = await encodedCell(makeCell(name, 'main_pro'))
    const { output } = decodeEncoded(encoded)
    expect(output, name).not.toMatch(/__recovered|^\(function|\["[a-z]\w*"\]/)
  }
})

describe('a value read once, by the next statement', () => {
  test('is written where it is read', () => {
    expect(cleaned('let a, r1; r1 = a.k; a = r1;')).toBe('let a;a=a.k;')
    expect(cleaned('let a, r1; r1 = a; switch (r1) { case 1: a = 2; }')).toBe(
      'let a;switch(a){case 1:a=2;}',
    )
    expect(cleaned('let a, r1, r2; r1 = a + 1; r2 = r1 * 2; a = r2;')).toBe(
      'let a;a=(a+1)*2;',
    )
    // Each write with a read of its own, and past what cannot tell.
    expect(cleaned('let a, r1; r1 = f(); a = r1; r1 = g(); a = r1;')).toBe(
      'let a;a=f();a=g();',
    )
    expect(cleaned('let a, r1; r1 = f(); a = a + r1;')).toBe('let a;a=a+f();')
    expect(cleaned('let r1; r1 = 1; g(r1);')).toBe('g(1);')
  })
  test('stays where the move could be told', () => {
    const stays = (source, code) => expect(cleaned(source)).toBe(code)
    // f could replace the global g.
    stays('let r1; r1 = f(); g(r1);', 'let value;value=f();g(value);')
    // The value writes a, or a function f calls does.
    stays(
      'let a, r1; r1 = a = 2; f = [a, r1];',
      'let a,value;value=a=2;f=[a,value];',
    )
    stays(
      'let a, b, r1; b = function () { a = 1; }; r1 = b(); b = a + r1;',
      'let a,b,value;b=function(){a=1;};value=b();b=a+value;',
    )
    // A call before the read, a read that may not run, one in another function or in every pass.
    stays('let r1; r1 = f(); g = h() + r1;', 'let value;value=f();g=h()+value;')
    stays(
      'let a, r1; r1 = f(); a = a && r1;',
      'let a,value;value=f();a=a&&value;',
    )
    stays(
      'let a, r1; r1 = f(); a = function () { return r1; };',
      'let a,value;value=f();a=function(){return value;};',
    )
    stays(
      'let r1; r1 = f(); while (r1) g();',
      'let value;value=f();while(value)g();',
    )
    // Read twice, or later.
    stays(
      'let a, r1; r1 = f(); a = r1 + r1;',
      'let a,value;value=f();a=value+value;',
    )
    stays(
      'let a, r1; r1 = f(); g(); a = r1;',
      'let a,value;value=f();g();a=value;',
    )
  })
  test('goes nowhere it would mean something else', () => {
    // A receiver, a direct eval, and a missing global that typeof hides.
    expect(cleaned('let a, r1; r1 = a.k; r1();')).toBe(
      'let a,value;value=a.k;value();',
    )
    expect(cleaned('let r1; r1 = eval; r1(1);')).toBe(
      'let value;value=eval;value(1);',
    )
    expect(cleaned('let a, r1; r1 = g; a = typeof r1;')).toBe(
      'let a,value;value=g;a=typeof value;',
    )
  })
  test('of some writes only leaves them all', () => {
    expect(
      cleaned('let a, r1; if (a) { r1 = 1; a = r1; } else r1 = 2; g(r1);'),
    ).toBe('let a,value;if(a){value=1;a=value;}else value=2;g(value);')
  })
})

describe('a value that is also stored', () => {
  test('is the value of the assignment', () => {
    expect(
      cleaned('let a, r1; r1 = f(); a = r1; if (r1 > 1) { g(a); }'),
    ).toBe('let a;if((a=f())>1){g(a);}')
    expect(cleaned('let a, r1; r1 = a - 1; a = r1; if (!r1) { g(); }')).toBe(
      'let a;if(!(a=a-1)){g();}',
    )
    expect(
      cleaned('let a, r1; a = {}; r1 = f(); a.p = r1; return r1;'),
    ).toBe('(function(){let a;a={};return a.p=f();})();')
    // One store in another.
    expect(
      cleaned(
        'let a, r1, r2; a = {}; r1 = f(); a.q = r1; r2 = r1; a.p = r2; a.o = r2;',
      ),
    ).toBe('let a;a={};a.o=a.p=a.q=f();')
  })
  test('in a comma expression', () => {
    expect(
      cleaned('let a, r1; while (r1 = a - 1, a = r1, r1 > 0) { g(a); }'),
    ).toBe('let a;while((a=a-1)>0){g(a);}')
    expect(cleaned('let r1; while (r1 = f(), r1) { g(); }')).toBe(
      'while(f()){g();}',
    )
    // The value of another part stays.
    expect(
      cleaned('let a, b, r1; while (b = a, r1 = a - 1, a = r1, b) { g(r1); }'),
    ).toBe('let a,b,value;while(b=a,value=a-1,a=value,b){g(value);}')
  })
  test('stays where the move could be told', () => {
    const stays = (source, code = source) =>
      expect(cleaned(source)).toBe(code.replaceAll('r1', 'value'))
    // The place is found before the value then: a getter, a global, a variable the value writes.
    stays('let a,r1;r1=f();a.b.p=r1;g=[r1];')
    stays('let r1;r1=f();g.p=r1;h=[r1];')
    stays('let a,b,r1;r1=a=b;a.p=r1;b=[r1];')
    stays('let a,b,r1;b=function(){a={};};r1=b();a.p=r1;b=[r1];')
    // The variable is read before the value, or the value twice more.
    stays('let a,b,r1;r1=f();a=r1;b=a+r1;')
    stays('let a,b,r1;r1=f();a=r1;b=r1+r1;')
    // Another statement comes between.
    stays('let a,b,r1;r1=f();a=r1;g();b=r1;')
    stays('let a,b,r1;r1=f();g();a=r1;b=r1;')
  })
})

describe('a value chosen by a condition', () => {
  test('is one value', () => {
    expect(
      cleaned('let a, r1; r1 = a; if (!r1) { r1 = {}; } g.p = r1; h(r1);'),
    ).toBe('let a,value;value=a||{};g.p=value;h(value);')
    expect(
      cleaned('let a, r1; r1 = f(); if (r1) { r1 = a = g(); } if (r1) { h(); }'),
    ).toBe('let a;if(f()&&(a=g())){h();}')
    expect(
      cleaned('let a, r1; if (a) { r1 = f(); } else { r1 = g(); } a = r1;'),
    ).toBe('let a;a=a?f():g();')
    // One in a branch of another.
    expect(
      cleaned(
        'let a, r1; if (a) { r1 = 1; } else { if (f()) { r1 = 2; } else { r1 = 3; } } a = r1;',
      ),
    ).toBe('let a;a=a?1:f()?2:3;')
  })
  test('in a comma expression', () => {
    expect(
      cleaned(
        'let a, r1, r2; while (r1 = a, !r1 ? void 0 : (r2 = a - 1, a = r2, r1 = !r2), r1) { g(); }',
      ),
    ).toBe('let a;while(a&&!(a=a-1)){g();}')
    expect(
      cleaned('let a, r1; while (r1 = a, r1 ? void 0 : r1 = f(), r1) { g(); }'),
    ).toBe('let a;while(a||f()){g();}')
  })
  test('stays where it is more than that', () => {
    const stays = (source) =>
      expect(cleaned(source)).toBe(source.replaceAll('r1', 'value'))
    // Another statement in a branch, a branch without the value, a named variable.
    stays('let a,r1;if(a){a=2;r1=1;}else{r1=3;}g.p=r1;')
    stays('let a,r1;r1=a;if(r1){r1=1;}else{a=2;}g.p=r1;')
    stays('let a,b;a=b;if(!a){a=1;}g(a,a);')
    // The second value reads the first, or another variable is tested.
    stays('let a,r1;r1=a;if(!r1){r1=[r1];}g.p=r1;')
    stays('let a,b,r1;r1=a;if(!b){r1=1;}g.p=r1;')
    // f may throw, and the first value is read then.
    expect(
      cleaned(
        'let a, r1; try { r1 = a; if (!r1) { r1 = f(); } } catch (e) { g(r1); }',
      ),
    ).toBe(
      'let a,value;try{value=a;if(!value){value=f();}}catch(error){g(value);}',
    )
  })
})

test('a value moves once the one after it has moved', () => {
  expect(
    cleaned('let a, b, r1, r2; r1 = a >>> 8; r2 = b; a = r1 ^ r2[a];'),
  ).toBe('let a,b;a=a>>>8^b[a];')
})

describe('a caught error', () => {
  test('has the name of the variable only its catch uses', () => {
    expect(cleaned('let a; try { f(); } catch (e) { a = e; g(a); }')).toBe(
      'try{f();}catch(a){g(a);}',
    )
    // One the program has no name for.
    expect(
      cleaned('let r1; try { f(); } catch (e) { r1 = e; g(r1, r1); }'),
    ).toBe('try{f();}catch(error){g(error,error);}')
  })
  test('is copied to a variable used elsewhere, or a parameter', () => {
    expect(cleaned('let a; try { f(); } catch (e) { a = e; } g(a);')).toBe(
      'let a;try{f();}catch(error){a=error;}g(a);',
    )
    expect(
      cleaned('g(function (a) { try { f(); } catch (e) { a = e; g(a); } });'),
    ).toBe('g(function(a){try{f();}catch(error){a=error;g(a);}});')
  })
  test('one catch in another', () => {
    expect(
      cleaned(
        'let a; try { f(); } catch (e) { try { g(); } catch (e) { a = e; } h(a); }',
      ),
    ).toBe('let a;try{f();}catch(error){try{g();}catch(error){a=error;}h(a);}')
  })
})

describe('a return without a value', () => {
  const inFunction = (source) =>
    cleaned(`g(function () { ${source} });`).slice(13, -3)
  test('goes where the function ends anyway', () => {
    expect(inFunction('f(); return void 0;')).toBe('f();')
    expect(
      inFunction('try { f(); return void 0; } catch (a) { return void 0; }'),
    ).toBe('try{f();}catch(error){}')
    expect(inFunction('if (a) { f(); return void 0; }')).toBe('if(a){f();}')
  })
  test('stays where it does something', () => {
    for (const source of [
      'return f();',
      'return void f();',
      'while(a){return void 0;}',
      'try{return void 0;}finally{f();}g();',
      // It stops the exception.
      'try{f();}finally{return void 0;}',
    ])
      expect(inFunction(source)).toBe(source)
  })
})

describe('the functions around the program', () => {
  test('one stays where the top level cannot hold the statements', () => {
    expect(cleaned('if (a) { f(); return void 0; } g();')).toBe(
      '(function(){if(a){f();return void 0;}g();})();',
    )
    expect(cleaned('let top; top = 1;')).toBe('(function(){let top;top=1;})();')
    expect(cleaned('f();', 'function helper() {}')).toBe(
      '(function(){function helper(){}f();})();',
    )
    expect(cleaned('f(function (top) { return top; });')).toBe(
      'f(function(top){return top;});',
    )
  })
})

describe('the names of what has none', () => {
  test('tell their role', () => {
    expect(
      cleaned('g(function () { let r1; r1 = [...arguments]; return r1[0]; });'),
    ).toBe('g(function(){let args;args=[...arguments];return args[0];});')
    expect(cleaned('x: while (f()) while (g()) break x;')).toBe(
      'loop:while(f())while(g())break loop;',
    )
    expect(
      cleaned('x: { y: { if (f()) break x; if (g()) break y; } h(); }'),
    ).toBe('block:{block2:{if(f())break block;if(g())break block2;}h();}')
  })
  test('are no other name where they are used', () => {
    // A global and a variable of the program; a property is none.
    expect(cleaned('let r1; r1 = f(); value(r1, r1);')).toBe(
      'let value2;value2=f();value(value2,value2);',
    )
    expect(cleaned('let r1; r1 = f(); g.value = r1 + r1;')).toBe(
      'let value;value=f();g.value=value+value;',
    )
    // An inner function's own, unless it reads the outer one.
    const inner = (read) =>
      cleaned(
        `let r1; r1 = f(); g(r1, function () { let r2; r2 = f(); g(r2, ${read}); });`,
      )
    expect(inner('r2')).toBe(
      'let value;value=f();g(value,function(){let value;value=f();g(value,value);});',
    )
    expect(inner('r1')).toBe(
      'let value;value=f();g(value,function(){let value2;value2=f();g(value2,value);});',
    )
  })
})
