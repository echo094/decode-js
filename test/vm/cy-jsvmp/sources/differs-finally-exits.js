var log = []
function returns(x) {
  try {
    try {
      if (x) return 'in'
    } catch (e) {
      return 'caught'
    } finally {
      log.push(1)
    }
    log.push('between')
  } finally {
    log.push(2)
  }
  return 'out'
}
function handler() {
  try {
    throw 1
  } catch (e) {
    return 'caught ' + e
  } finally {
    log.push(3)
  }
}
var results = [returns(1), returns(0), handler()]
var i = 0
do {
  try {
    if (i === 1) continue
    log.push('i' + i)
  } finally {
    log.push('f' + i)
  }
  log.push('a' + i)
} while (++i < 3)
for (var j = 0; j < 5; j += 1) {
  try {
    if (j == 3) break
  } finally {
    log.push('g' + j)
  }
}
window.TEST_OUTPUT = [results, log]
