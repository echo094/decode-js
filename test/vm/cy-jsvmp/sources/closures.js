function counter(step) {
  var n = 0
  return {
    add: function () {
      n += step
      return n
    },
    read: function () {
      return n
    },
  }
}
var a = counter(1)
var b = counter(10)
a.add()
a.add()
b.add()
function deep(x) {
  return function (y) {
    return function (z) {
      return x + y + z
    }
  }
}
window.TEST_OUTPUT = [a.read(), b.read(), deep(1)(2)(3)]
