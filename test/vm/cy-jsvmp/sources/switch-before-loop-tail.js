var log = []
for (var i = 0; i < 6; i += 1) {
  switch (i) {
    case 2:
    case 3:
      log.push('x' + i)
      break
    case 4:
      log.push('four')
      break
    default:
      log.push(i)
  }
  log.push('.')
}
var j = 0
do {
  switch (j) {
    case 1:
    case 2:
      log.push('a')
    case 3:
      log.push('b')
      break
    default:
      log.push('c')
  }
  j += 1
} while (j < 5)
var m = 0
while (m < 4) {
  m += 1
  if (m === 1) log.push('f')
  else {
    if (m === 2) continue
    log.push('g')
  }
  log.push(',')
}
function stops(at) {
  for (var k = 0; k < 5; k += 1) {
    switch (k) {
      case 1:
      case 2:
        log.push('d')
        break
      case 3:
        if (at) return k
      default:
        log.push('e')
    }
    log.push(';')
  }
  return 'end'
}
log.push(stops(false), stops(true))
window.TEST_OUTPUT = log
