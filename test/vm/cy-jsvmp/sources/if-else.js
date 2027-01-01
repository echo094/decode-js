function kind(n) {
  if (n < 0) return 'negative'
  if (n === 0) {
    return 'zero'
  } else if (n < 10) {
    return 'small'
  } else {
    return 'large'
  }
}
function declares(n) {
  if (n) {
    var one = 1
  } else {
    var two = 2
  }
  return [one, two]
}
window.TEST_OUTPUT = [declares(0), declares(1), kind(-1), kind(0), kind(5), kind(50)]
