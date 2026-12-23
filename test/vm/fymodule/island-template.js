// A hand-written bytecode island in the fymodule template, for the island tests: the prelude's
// helpers (\`call.bind\`-bound built-ins, a copy, a signal record, the unbound-name throw), and an
// island IIFE with an interpreter fetching four words per instruction, a four-bit flag tree, a
// closure maker and a blob string cached by offset.

export const prelude = ({ extra = '' } = {}) => `
  var zn = void 0, k = null;
  if ("undefined" != typeof globalThis) k = globalThis;
  else { if ("undefined" == typeof window) throw new Error("no global"); k = window; }
  function g(l, n) { for (var i in n) l[i] = n[i]; return l; }
  var Gl = Array, c = Uint16Array, Al = Function.prototype.call, Bl = Function.prototype.apply,
    sl = Gl.prototype.push, Zl = Gl.prototype.pop, nn = Gl.prototype.splice, Cl = String,
    q = Cl.fromCharCode;
  function Y(l) { return l.call.bind(l); }
  var o = Y(Al), a = Y(Bl), e = Y(sl), u = Y(Zl), t = Y(nn);
  function s(l, n, i) { this.t = l, this.v = n, this.a = i; }
  function O(l) { throw new ReferenceError(l + " is not defined"); }
  var v = [];
  ${extra}`

// The handlers, by flag bits 8 4 2 1 (each a block of the dispatch tree).
export const handlers = {
  load: '(i = r)[f = C] = A;',
  add: '(i = r)[f = C] = r[A] + r[B];',
  hostWrite: 'v[A] = r[B];',
  jump: 'h += A;',
  ret: 'throw i = D, f = r[A], i = new s(i, f);',
  push: 'e(b, r[A]);',
  call: `try {
      J = void 0; Q2 = r; el = h;
      e(p, k); e(j, d);
      i = b; f = b.length; f -= A;
      d = t(i, f);
      i = r[B];
      J = a(i, null, d);
    } finally { k = u(p), d = u(j), r = Q2, h = el; }
    (i = r)[f = C] = J;`,
  closure: `i = function cm(a2, t2) {
      var i2, l2;
      l2 = 0;
      var v2 = g(i2 = {}, l2 = k), s2 = a2;
      (i2 = r)[l2 = t2] = function () {
        var g2 = arguments, t3, c3, f3, h3, w3, i3;
        t3 = 0; c3 = 0; f3 = r; h3 = k; w3 = d;
        k = v2; r = []; d = g2; T = 0;
        e(E, void 0); e(H, G);
        i3 = o(t3 = F, this, c3 = s2 + 1);
        u(H); u(E);
        r = f3; k = h3; d = w3;
        if (V) return V = 0, i3;
        if (m) throw m = 0, i3;
        throw i3;
      };
    };
    o(i, this, f = A, J = C);`,
  string: `(f = S[A]) && (f = B), (i = f) ? (i = r)[f = C] = S[A]
      : (i = q, f = W.buffer, f = new c(f, A, B), J = a(i, null, f), (i = r)[f = C] = J, (i = S)[f = A] = J);`,
  argument: '(i = r)[f = C] = d[A];',
}

// The sample's global read, for a slot no program of \`words\` uses: R[C] = the global named R[A],
// read through the global object \`Kg\` (\`globalObject\` declares it), or the unbound-name throw.
export const globalRead =
  'i = r; f = C; J = r[A]; (Q2 = J in Kg) ? Q2 = Kg[r[A]] : (J = r[A], Q2 = O(J)); i[f] = Q2;'
export const globalObject = `
  var Kg = null;
  if ("undefined" != typeof globalThis) Kg = globalThis;
  else { if ("undefined" == typeof window) throw new Error("no global"); Kg = window; }`

export const tree = (h, x10 = '') => `
  if (x8) { if (x1) { ${h.argument} } else { ${h.string} } }
  else if (x4) {
    if (x2) { if (x1) { ${h.closure} } else { ${h.call} } }
    else { if (x1) { ${h.push} } else { ${h.ret} } }
  } else {
    if (x2) { if (x1) { ${h.jump} } else { ${h.hostWrite} } }
    else { if (x1) { ${h.add} } else { ${h.load} ${x10} } }
  }`

// A program: the prelude, then the island IIFE with `words` as its bytecode and `blob` as its
// string bytes; `around` the code written before and after the IIFE's `!function () {…}()` in its
// statement; `result` the value written to RESULT (the slot array `v` itself by default).
// The bytecode try protocol of the sample, for \`withTry\`: a fifth flag bit (16) selects the type
// test (17), the protocol's finally (16) and the catch body's read of the caught value (18); the
// try entry, the handler push, a throw and a normal completion take the push, jump, add and call
// slots. Markers live on H (the frame pushes G, the no-handler marker 0), records on X, handler
// PCs on N; types: 0 normal, 1 break, 2 throw.
export const tryHandlers = {
  ...handlers,
  push: 'e(H, Lm), e(X, 0);',
  jump: 'e(N, h), h = A;',
  add: 'throw r[A];',
  call: 'throw i = new bl(Yn, 0, -1);',
}
const tryTree = `
  if (x2) { J = X[X.length - 1], J.type = Yn, (i = r)[f = C] = J.value; }
  else if (x1) { J = X[X.length - 1], i = J.type, h += i == 2 ? 0 : 1; }
  else {
    u(H); J = u(X);
    if (J.type == Qt) throw J;
    if (J.type == Kb) { h = J.target; }
  }`
const tryCatch = `
          if ((i = l instanceof bl) || (l = new bl(Qt, l)), i = H.length, (el = (Q2 = H[i -= 1]) == G) || (el = !Q2), i = el) {
            m = 1; var w0 = l.value; K = 3; break l;
          }
          (i = (i = l.type) != (f = Yn)) && (i = X, f = X.length, i[f -= 1] = l), h = u(N);`

export const program = ({
  words,
  extra,
  handlers: h = handlers,
  load = '',
  withTry = false,
  start = 0,
  owner = '',
  blob = [104, 105, 33],
  around = ['', ''],
  result = 'v',
}) => `
!function () {
  ${prelude({ extra: (withTry ? 'function bl(l, n, i) { this.type = l, this.value = n, this.target = i; }' : '') + (extra ?? '') })}
  ${around[0]}!function () {
    function F(param) {
      var Q, U, A, B, C, f, i, nl, K, J, Q2, el, x1, x2, x4, x8, x16;
      nl = h; h = param;
      while (true) {
        Q = z[U = 4 * h];
        x1 = (i = Q) & (f = 1);
        x2 = (i = Q) & (f = 2);
        i = Q; f = 1 << 2; x4 = i & f;
        x8 = ~(~((i = Q) & (f = 8)) & ~(i & f));
        ${withTry ? 'x16 = (i = Q) & (f = 16);' : ''}
        A = z[U + 1]; B = z[f = U + 2]; C = z[U + 3];
        K = 0;
        l: try {
          ${withTry ? `if (x16) { ${tryTree} } else { ${tree(h, load)} }` : tree(h, load)}
        } catch (l) {
          if (i = l instanceof s) {
            if (i = (i = l.t) == (f = D)) { V = 1, h = nl, i = l.v, K = 1; break l; }
          }
          ${withTry ? tryCatch : 'm = 1; var w0 = l; K = 3; break l;'}
        }
        if (3 == K) break;
        if (1 == K) return i;
        h += 1;
        continue;
      }
      return w0;
    }
    var y, y0, f;
    (y0 = []).push(${blob.join(', ')});
    var W = new c(y0);
    f = -1, (y = []).push(${words.join(', ')});
    var z = y, r = [], b = [], p = [], j = [], d = [], E = [], H = [], G = 0, T = 0;
    var k = {}, D = {}, S = {}, V = 0, m = 0, h = void 0;
    ${withTry ? 'var X = [], N = [], Lm = 1, Yn = 0, Kb = 1, Qt = 2;' : ''}
    ${owner}
    var res = o(F, this, ${start});
    if (m) throw m = 0, res;
  }()${around[1]};
  RESULT = ${result};
}();`

// pc: flag A B C. The root makes a closure (entry 10), calls it with 5, stores 15 in v[0], stores
// the blob's "hi" in v[1], jumps over one write and returns; the closure adds 10 to its argument.
export const words = [
  [7, 9, 0, 0], //  0  R0 = closure, entry 9 + 1
  [0, 5, 0, 1], //  1  R1 = 5
  [5, 1, 0, 0], //  2  push R1
  [6, 1, 0, 2], //  3  R2 = R0(one argument)
  [2, 0, 2, 0], //  4  v[0] = R2
  [8, 0, 2, 3], //  5  R3 = blob(offset 0, length 2)
  [2, 1, 3, 0], //  6  v[1] = R3
  [3, 1, 0, 0], //  7  jump over 8
  [2, 2, 1, 0], //  8  v[2] = R1 (skipped)
  [4, 2, 0, 0], //  9  return R2
  [9, 0, 0, 0], // 10  R0 = arguments[0]
  [0, 10, 0, 1], // 11  R1 = 10
  [1, 0, 1, 2], // 12  R2 = R0 + R1
  [4, 2, 0, 0], // 13  return R2
].flat()
