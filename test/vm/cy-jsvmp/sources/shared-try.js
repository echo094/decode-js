var log = []
function cbb_guard(x) {
  try {
    return 'got ' + x
  } catch (e) {
    return 'caught ' + e
  }
}
log.push(cbb_guard(1))
log.push('after')
window.TEST_OUTPUT = log.slice()
