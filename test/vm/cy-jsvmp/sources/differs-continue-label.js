var out = []
var i = 0
outer: while (i < 3) {
  i += 1
  var j = 0
  while (j < 3) {
    j += 1
    if (j === 2) continue outer
    out.push(i * 10 + j)
  }
}
window.TEST_OUTPUT = out
