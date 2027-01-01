var log = []
function run(fail) {
  try {
    log.push('try')
    if (fail) throw new Error('bad')
    log.push('after')
  } catch (e) {
    log.push(e.message)
  } finally {
    log.push('finally')
  }
  return log.length
}
run(false)
run(true)
try {
  try {
    throw 1
  } catch (e) {
    throw e + 1
  }
} catch (e) {
  log.push(e)
}
window.TEST_OUTPUT = log
