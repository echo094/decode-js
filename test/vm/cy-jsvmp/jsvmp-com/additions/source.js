function assigned(s) {
  var a = s
  s = s + 1
  return [a, s]
}
function compound(s) {
  var a = s
  s += 1
  return [a, s]
}
function property(s) {
  var o = { k: s }
  var a = o.k
  o.k = o.k + 1
  o.k
  o.k += 1
  return [a, o.k]
}
function declared(s) {
  var a = s
  var s = s + 1
  return [a, s]
}
function copied(s) {
  var t = s - 1
  s
  s = t
  return s
}
function mixed(s) {
  var a = s
  s = s + 1
  var n = 1
  n++
  return [a, s, n]
}
window.TEST_OUTPUT = [assigned('a'), compound('a'), property('a'), declared('a'), copied('5'), mixed('a')]
