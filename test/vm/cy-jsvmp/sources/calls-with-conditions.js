function join(a, b, c) {
  return [a, b, c].join('/')
}
var t = 1
var o = { m: join, k: { v: t ? [1, { w: t && 2 }] : 0 } }
var out = [
  join(t ? 1 : 2, t ? 3 : 4, join(1, t && 5, t || 6)),
  o.m(t ? 1 : 2, 2, o.m(3, t ? 4 : 5, 6)),
  (t ? join : null)(1, 2, 3),
  (null || join)(1, t ? 2 : 3, 4),
  join(t == 2 ? 'one' : t == 1 ? join('t', t ? 'wo' : '', 1) : 'many', 2, 3),
]
var i = 0
while ((i < 10 && (i < 5 || i == 7)) || i == 5) {
  i += 1
  if (i % 2) out.push(i)
}
window.TEST_OUTPUT = [out, o.k]
