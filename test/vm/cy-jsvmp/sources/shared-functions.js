var log = []
function cbb_add(a, b) {
  return a + b
}
function cbb_kind(n) {
  if (n < 0) {
    return 'low'
  } else if (n == 0) {
    return 'zero'
  }
  for (var i = 0; i < 5; i += 1) {
    if (i == n) {
      return 'found ' + i
    }
  }
  return n > 9 && n < 100 ? 'two digits' : 'high'
}
function cbb_adder(by) {
  function add(n) {
    return n + by
  }
  var twice = (n) => n * 2
  return [add(1), twice(by)]
}
function outer(n) {
  var sum = cbb_add(cbb_add(n, 1), cbb_add(n ? 10 : 20, 3))
  return sum + cbb_add(n || 7, cbb_kind(n))
}
if (cbb_add(1, 1) == 2) {
  log.push(cbb_kind(-1), cbb_kind(0), cbb_kind(3), cbb_kind(12), cbb_kind(500))
}
log.push(outer(0), outer(2))
var made = cbb_adder(4)
log.push(made[0], made[1])
window.TEST_OUTPUT = log
