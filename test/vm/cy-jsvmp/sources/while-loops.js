var out = []
var i = 0
while (i < 6) {
  i += 1
  if (i === 2) continue
  if (i === 5) break
  out.push(i)
}
var j = 0
do {
  j += 1
} while (j < 4)
window.TEST_OUTPUT = [out, i, j]
