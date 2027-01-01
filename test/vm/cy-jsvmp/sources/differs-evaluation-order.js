var log = []
function callee() {
  log.push('callee')
  return function () {}
}
function argument() {
  log.push('argument')
  return 0
}
callee()(argument())
var list = [1]
list[argument()] += 5
window.TEST_OUTPUT = [log, list]
