var out = []
var i = 0
do {
  i += 1
  if (i === 2) continue
  out.push(i)
} while (i < 4)
window.TEST_OUTPUT = out
