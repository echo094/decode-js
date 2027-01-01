var log = []
function clauses(x) {
  switch (x) {
    case 1:
      for (var i = 0; i < 5; i++) {
        if (i == 2) break
        log.push(i)
      }
      break
    case 2:
      log.push('two')
    case 3:
      while (x < 5) {
        x = x + 1
        log.push('w' + x)
      }
      break
    case 4:
      do {
        log.push('d' + x)
        x = x + 1
      } while (x < 6)
      break
    default:
      for (var k in { a: 1, b: 2 }) log.push(k)
  }
  log.push('end')
}
for (var n = 1; n < 6; n++) clauses(n)
function inLoop(x) {
  while (x < 9) {
    x = x + 1
    if (x > 3) {
      for (var i = 0; i < 4; i++) {
        if (i == x - 2) break
        log.push('i' + i)
      }
      break
    }
    log.push('go' + x)
  }
  log.push('left')
}
inLoop(1)
inLoop(3)
inLoop(9)
window.TEST_OUTPUT = log
