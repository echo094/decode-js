var out = []
for (var i = 0; i < 3; i++) out.push(i)
for (var j = 5; j > 0; j -= 2) {
  if (j === 1) break
  out.push(j)
}
var k = 0
for (;;) {
  k += 1
  if (k > 3) break
}
out.push(k)
window.TEST_OUTPUT = out
