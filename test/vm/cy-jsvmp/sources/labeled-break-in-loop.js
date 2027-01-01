// The lengths matter: each `break` leads where a misplaced `continue` of its loop would.
var out = []
for (var i = 0, j = 0; i < 4; i += 1, j += 2) {
  block: {
    if (i === 1) break block
    out.push(i)
  }
  out.push('after ' + j)
}
var n = 0
do {
  n += 1
  part: {
    if (n === 2) break part
    out.push('do ' + n)
  }
  0
} while (n < 3)
window.TEST_OUTPUT = out
