var calls = []
function note(name, value) {
  calls.push(name)
  return value
}
var a = note('a', 0) || note('b', 'x')
var b = note('c', 1) && note('d', 'y')
var c = note('e', '') && note('f', 2)
window.TEST_OUTPUT = [a, b, c, calls.join('')]
