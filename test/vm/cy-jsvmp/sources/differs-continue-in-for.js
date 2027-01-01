var out = []
for (var i = 0; i < 5; i++) {
  if (i === 2) {
    out.push('skip')
    continue
  }
  out.push(i)
  out.push(i + 10)
}
window.TEST_OUTPUT = out
