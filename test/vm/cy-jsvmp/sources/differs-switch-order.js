var log = []
function note(x) {
  log.push(x)
  return x
}
switch (note(2)) {
  case note(1):
    log.push('a')
    break
  case note(2) ? 2 : 3:
    log.push('b')
    break
  case note(3) || 4:
    log.push('c')
}
function middle(n) {
  var r = ''
  switch (n) {
    case 1:
      r += '1'
    default:
      r += 'd'
    case 2:
      r += '2'
      break
    case 3:
      r += '3'
  }
  return r
}
window.TEST_OUTPUT = [log, middle(1), middle(2), middle(3), middle(9)]
