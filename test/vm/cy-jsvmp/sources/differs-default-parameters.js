function all(a, b = a ? a + 1 : 2, c = [b], d) {
  return [a, b, c, d]
}
function apply(a, f = (x) => x * 2) {
  return f(a)
}
window.TEST_OUTPUT = [all(1), all(0), all(1, 2, 3, 4), apply(2), apply(2, (x) => x)]
