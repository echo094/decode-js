var log = []
window.cbb_prg = function () {
  log.push('ran ' + [].slice.call(arguments))
}
window.cbb_prgnx = window.cbb_prgunx = function () {
  log.push('switching')
}
function plus(a, b) {
  return a + b
}
function cbb_letters(n, tail) {
  for (var i = 0; i < n; i += 1) {
    log.push('a' + i)
  }
  log.push(tail)
  return 'letters'
}
function cbb_numbers(from) {
  cbb_prgnx()
  log.push(from)
  cbb_prgunx()
  log.push(from + 1)
  return 'numbers'
}
function start(n) {
  if (n) {
    cbb_prg(cbb_letters(plus(1, n), n ? 'yes' : 'no'), cbb_numbers(n && 7))
  }
  return 'started'
}
log.push(start(1))
window.TEST_OUTPUT = log
