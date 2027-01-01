var out = []
var i = 0
while (i < 5) {
  i += 1
  switch (i) {
    case 2:
      continue
    case 4:
      out.push('four')
      break
    default:
      out.push(i)
  }
  out.push('end')
}
window.TEST_OUTPUT = out
