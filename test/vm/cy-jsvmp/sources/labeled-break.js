var out = []
outer: for (var i = 0; i < 3; i++) {
  for (var j = 0; j < 3; j++) {
    if (i === 1 && j === 1) break outer
    out.push(i * 10 + j)
  }
}
block: {
  out.push('in')
  break block
}
window.TEST_OUTPUT = out
