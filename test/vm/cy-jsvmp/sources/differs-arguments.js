function same(a) {
  return a
}
function withDefault(a, b = 3) {
  return a + b
}
window.TEST_OUTPUT = [same(null), withDefault(1), withDefault(1, 2)]
