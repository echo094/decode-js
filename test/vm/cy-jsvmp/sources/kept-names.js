window.free = 'global'
var add = (x) => (y) => x + y
var shadow = (x) => {
  var inner = ((x) => x * 2)(x + 1)
  return [x, inner]
}
var deep = (x) => (y) => (x) => x + y
var parameter = (free) => free
var reads = () => free
var counts = (n) => {
  n++
  var twice = () => n + n
  return [n, twice()]
}
window.TEST_OUTPUT = [add(1)(2), shadow(1), deep(1)(2)(3), parameter('own'), reads(), counts(1)]
