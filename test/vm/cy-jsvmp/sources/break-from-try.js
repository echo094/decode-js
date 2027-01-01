var out = []
for (var i = 0; i < 4; i++) {
  try {
    if (i === 2) break
    out.push(i)
  } catch (e) {
    out.push('caught')
  }
}
window.TEST_OUTPUT = [out, i]
