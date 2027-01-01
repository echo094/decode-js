function counter() {
  var n = 0
  return function () {
    n++
    return n
  }
}
var next = counter()
window.TEST_OUTPUT = [next(), next(), next()]
