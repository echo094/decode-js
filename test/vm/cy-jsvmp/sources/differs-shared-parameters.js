function cbb_default(x, y = 5) {
  return [x, y]
}
function cbb_two(x, y) {
  return [x, y]
}
window.TEST_OUTPUT = [cbb_default(1, 2), cbb_two(1, 2, 3)]
