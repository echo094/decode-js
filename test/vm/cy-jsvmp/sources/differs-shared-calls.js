function cbb_sum(n) {
  if (n < 1) return 0
  return cbb_sum(n - 1) + n
}
window.TEST_OUTPUT = cbb_sum(3)
