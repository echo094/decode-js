// Random host programs over the forms the fymodule host stages rewrite: a function's variables
// written and read in expressions, sequences, arms, loops, labeled blocks and `try`s, some of them
// shared with a nested function. The same seed gives the same program. The program logs what it
// does (the values it reaches, the getters and calls it runs, what it throws) into RESULT.

// A seeded generator of numbers in [0, 1) (mulberry32).
function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

const locals = ['a', 'b', 'c', 't']
// The locals twice, so they are named more often; `g` and `h` belong to the outer function.
const names = [...locals, ...locals, 'p', 'q', 'g', 'h']
const literals = '0,1,2,"x","length",null,void 0,!0,"k"'.split(',')
const binary = '+,-,*,<,===,!==,==,&,|,>>'.split(',')

class Writer {
  constructor(seed) {
    this.random = random(seed)
    this.counters = 0
    this.labels = 0
  }

  below(count) {
    return Math.floor(this.random() * count)
  }

  pick(items) {
    return items[this.below(items.length)]
  }

  name() {
    return this.pick(names)
  }

  member() {
    const byName = `o[${this.name()}]`
    const fixed = 'o.k,o.m,o["k"],o[K],o[N],g.k,o.z'.split(',')
    return this.pick([...fixed, byName])
  }

  // An expression whose operands nest at most `depth` deep.
  expression(depth) {
    const sub = () => this.expression(depth - 1)
    const forms = [
      () => this.pick(literals),
      () => this.name(),
      () => this.member(),
      () => `(${sub()} ${this.pick(binary)} ${sub()})`,
      () => `(${sub()} ${this.pick(binary)} ${sub()})`,
      () => `(${sub()} ${this.pick(['&&', '||'])} ${sub()})`,
      () => `(${sub()} ? ${sub()} : ${sub()})`,
      () => `[${sub()}, ${sub()}]`,
      () => `L(${sub()})`,
      () => `(${this.name()} = ${sub()})`,
      () => `(${this.name()} ${this.pick(['+=', '-=', '|='])} ${sub()})`,
      () => this.pick([`${this.name()}++`, `--${this.name()}`, 'o.k++']),
      () => this.pick([`w(${sub()})`, `o.f(${sub()})`, `(0, o.f)(${sub()})`]),
      () => `(${sub()}, ${sub()})`,
      () =>
        this.pick(['!', '-', 'typeof ', 'void ']) + String(this.expression(0)),
      () => `(o.k = ${sub()})`,
      () => `{ x: ${sub()}, y: ${sub()} }.${this.pick(['x', 'y'])}`,
    ]
    return forms[this.below(depth <= 0 ? 3 : forms.length)]()
  }

  // An expression that may start a statement: an object literal in parentheses.
  value(depth) {
    const text = this.expression(depth)
    return text.startsWith('{') ? `(${text})` : text
  }

  write() {
    return `${this.pick(locals)} = ${this.value(2)}`
  }

  // A write and the uses the folds look for just after it.
  writeThenUse() {
    const a = this.pick(locals)
    const b = this.pick(locals)
    const value = this.pick([this.name(), this.member(), this.value(1)])
    const use = this.pick([
      `L(${a});`,
      `${b} = ${a};`,
      `L([${this.name()}, ${a}]);`,
      `${b} = ${a}; L([${b}, ${a}]);`,
    ])
    return `${a} = ${value}; ${use}`
  }

  writeThenUseItems() {
    const a = this.pick(locals)
    const use = () => this.pick([this.write(), `L(${a})`, `o.m = ${a}`])
    return `${a} = ${this.value(1)}, ${use()};`
  }

  counter() {
    return `i${this.counters++}`
  }

  forLoop(body) {
    const i = this.counter()
    const head = `var ${i} = 0; ${i} < ${1 + this.below(3)}; ${i}++`
    const statements = body()
    const leave =
      this.random() < 0.3
        ? ` if (${this.value(1)}) ${this.pick(['break', 'continue'])};`
        : ''
    return `for (${head}) { ${statements}${leave} }`
  }

  whileLoop(body) {
    const i = this.counter()
    const first = this.pick(['', `${this.write()}, `])
    const test = `${first}${i} < ${1 + this.below(3)}`
    return `${i} = 0; while (${test}) { ${body()} ${i}++; }`
  }

  labeledBlock(body) {
    const label = `z${this.labels++}`
    return `${label}: { ${body()} if (${this.value(1)}) break ${label}; ${body()} }`
  }

  ifStatement(body) {
    const taken = `if (${this.value(1)}) { ${body()} }`
    return this.random() < 0.5 ? `${taken} else { ${body()} }` : taken
  }

  leave() {
    return this.pick([
      `return ${this.value(1)};`,
      `if (${this.value(1)}) return ${this.value(1)};`,
      `if (${this.value(0)}) throw ${this.value(0)};`,
    ])
  }

  statement(depth) {
    const body = () => this.statements(depth - 1)
    const forms = [
      () => `${this.write()};`,
      () => `${this.write()};`,
      () => `${this.write()};`,
      () => `L(${this.value(2)});`,
      () => this.writeThenUseItems(),
      () => this.writeThenUse(),
      () =>
        `${this.value(1)} ${this.pick(['&&', '||'])} (${this.write()}, L(${this.name()}));`,
      () => this.ifStatement(body),
      () => this.ifStatement(body),
      () => this.forLoop(body),
      () => this.forLoop(body),
      () => `try { ${body()} } catch (e) { L(typeof e); ${body()} }`,
      () => this.leave(),
      () => this.whileLoop(body),
      () => this.labeledBlock(body),
    ]
    return forms[this.below(depth <= 0 ? 7 : forms.length)]()
  }

  statements(depth) {
    const count = 1 + this.below(3)
    return Array.from({ length: count }, () => this.statement(depth)).join(' ')
  }

  // A nested function reading or writing one of the locals, or none.
  nested() {
    if (this.random() >= 0.4) return ''
    const body = this.pick([
      `return ${this.pick(locals)};`,
      `${this.write()};`,
      `L(${this.pick(locals)}); return ${this.value(1)};`,
    ])
    return `var u = function () { ${body} };`
  }
}

/** The random host program of `seed`. */
export function randomHostProgram(seed) {
  const writer = new Writer(seed)
  const count = 3 + writer.below(4)
  const body = Array.from({ length: count }, () => writer.statement(2))
  const nested = writer.nested()
  const counters = Array.from({ length: writer.counters }, (_, i) => `i${i}`)
  return `(function () {
  var g = { k: 3 }, h = 1, K = "k", N = "length";
  var log = [], count = 0;
  function show(x) {
    if (typeof x === "function") return "function";
    if (x === o) return "o";
    if (typeof x !== "object" || !x) return String(x) + typeof x;
    // One that holds o runs its getters, one of which throws, or holds itself.
    try { return JSON.stringify(x); } catch (e) { return "object"; }
  }
  function L(x) {
    if (++count > 60) throw "stop";
    log.push(show(x));
    return x;
  }
  function w(x) { L("w"); g = x; h = x; return 5; }
  var o = {
    k: 1,
    get m() { L("m"); h = h + 1; return 7; },
    set m(x) { L(x); },
    get z() { throw "z"; },
    f: function (x) { L(this === o); o.k = x; return x; },
    length: 4
  };
  function f(p, q) {
    var ${[...locals, ...counters].join(', ')};
    ${nested}
    ${body.join('\n    ')}
    ${nested && 'L(u());'}
    return [a, b, c, t].map(L);
  }
  function run(p, q) {
    try { L(f(p, q)); } catch (e) { log.push("threw " + (e instanceof Error ? e.name : show(e))); }
  }
  run(1, "s"); run(0, o);
  RESULT = log.concat([o.k, h, g].map(show));
})();`
}
