function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2)
}
var fact = function self(n) {
  return n ? n * self(n - 1) : 1
}
var twice = (n) => n * 2
function count() {
  return arguments.length
}
window.TEST_OUTPUT = [fib(10), fact(5), twice(4), count(1, 2, 3), typeof later]
function later() {
  return 1
}
