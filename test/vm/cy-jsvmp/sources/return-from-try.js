function first(list) {
  for (var i = 0; i < list.length; i++) {
    try {
      if (list[i] > 1) return list[i]
    } catch (e) {
      return 'error'
    }
  }
  return 'none'
}
function caught() {
  try {
    throw 'x'
  } catch (e) {
    return e + 'y'
  }
}
window.TEST_OUTPUT = [first([1, 2, 3]), first([0]), caught()]
