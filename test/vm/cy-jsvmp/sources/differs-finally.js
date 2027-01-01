var log = []
function returns() {
  try {
    return 1
  } finally {
    log.push('returns')
  }
}
function throws() {
  try {
    throw new Error('lost')
  } finally {
    log.push('throws')
  }
}
returns()
try {
  throws()
} catch (e) {
  log.push('caught')
}
window.TEST_OUTPUT = log
