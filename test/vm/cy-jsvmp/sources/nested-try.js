var log = []
try {
  throw 1
} catch (a) {
  try {
    throw 2
  } catch (b) {
    log.push(a + b)
  } finally {
    log.push('finally')
  }
  log.push('after')
}
for (var i = 0; i < 6; i += 1) {
  try {
    if (i == 1) throw 'thrown'
    if (i == 4) break
    log.push(i)
  } catch (e) {
    if (i == 1) log.push(e)
    else break
  }
}
try {
  for (var j = 0; j < 9; j += 1) if (j == 2) break
  log.push(j)
} finally {
  log.push('done')
}
var read
try {
  throw 'kept'
} catch (e) {
  read = function () {
    return e
  }
}
log.push(read())
window.TEST_OUTPUT = log
