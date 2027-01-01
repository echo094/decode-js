function joined(p) {
  p = p + 1
  p++
  return p
}
function called(s) {
  s
  var s = String(1)
  return s
}
function other(s, z) {
  z
  var s = s + 1
  z++
  return [s, z]
}
function chained(p, q) {
  p = ++q
  p++
  return p
}
function through(p) {
  var q
  q = p + 1
  p = q
  p++
  return p
}
function steps(p) {
  p = p + 2
  p++
  return p
}
function named(p) {
  var one = 1
  p = p + one
  p++
  return p
}
function stored(v) {
  var o = {}
  o.n = v
  o.n++
  return o.n
}
function members(o) {
  o.n = o.n + 1
  o.k++
  return [o.n, o.k]
}
window.TEST_OUTPUT = [
  joined('a'),
  called(''),
  other('a', 1),
  chained(1, 2),
  through('a'),
  steps(1),
  named('a'),
  stored(3),
  members({ n: 'a', k: 1 }),
]
