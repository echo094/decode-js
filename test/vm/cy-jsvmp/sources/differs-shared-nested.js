function cbb_outer(x) {
  return cbb_inner(x) + 1
  function cbb_inner(y) {
    return y * 2
  }
}
window.TEST_OUTPUT = cbb_outer(3)
