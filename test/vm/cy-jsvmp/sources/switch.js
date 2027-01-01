function pick(n) {
  var out = []
  switch (n) {
    case 1:
      out.push('one')
    case 2:
      out.push('two')
      break
    case 3:
      return 'three'
    default:
      out.push('other')
  }
  return out.join('-')
}
window.TEST_OUTPUT = [pick(1), pick(2), pick(3), pick(4)]
