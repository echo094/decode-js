var log = []
function note(what) {
  log.push(what)
  return what
}
function cbb_first(x) {
  note('first ' + x)
}
function cbb_second(y) {
  note('second')
  return 'end'
}
window.TEST_OUTPUT = [cbb_first(1), log]
