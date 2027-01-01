function deep(p) {
  return function () {
    return function () {
      p += 1
      return function () {
        return p
      }
    }
  }
}
function make() {
  var n = 0
  return {
    inc: function () {
      n += 1
      return n
    },
    get: function () {
      return n
    },
  }
}
function two(a, b) {
  return function () {
    return function () {
      return [b, a]
    }
  }
}
var x = make()
var y = make()
x.inc()
x.inc()
y.inc()
var product = (function (a, b) {
  return a * b
})(3, 4)
function total() {
  var sum = 0
  for (var i = 0; i < arguments.length; i += 1) sum += arguments[i]
  return sum
}
window.TEST_OUTPUT = [
  total(1, 2, 3),
  deep(1)()()(),
  two(1, 2)()(),
  x.get(),
  y.get(),
  product,
  typeof missing,
  delete x.inc,
  x.inc,
]
