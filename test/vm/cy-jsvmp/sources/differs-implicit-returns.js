var log = []
var next = (x) => x + 1
var choose = (x) => (x ? next(x) : 0)
var both = (a, b) => a && b
var nothing = (x) => {
  log.push(x)
  log.push(x)
}
function Box(value) {
  this.value = value
}
var o = { y: 'y' }
var inner = { inner: 1 }
function stop(x) {
  log.push('stop')
  if (x) log.push('x')
  if (x > 1) return
  log.push('end')
  var kept = 1
}
function uneven(x) {
  if (x) {
    log.push('u')
    log.push('v')
  } else log.push('w')
  return
}
function chosen(x) {
  switch (x) {
    case 1:
      log.push('one')
      break
    default:
      log.push('other')
  }
  return
}
function guarded(x) {
  try {
    if (!x) throw 1
    log.push(x.y)
  } catch (e) {
    log.push('caught')
  }
  return
}
function loops(x) {
  log.push('loops')
  while (x > 0) x -= 1
}
var three = [1, 2, 3].map((x) => x * 2)
window.TEST_OUTPUT = [
  [next(1), choose(2), choose(0), both(1, 2), nothing(1), stop(0), stop(1), stop(2)],
  [uneven(1), uneven(0), loops(2), chosen(1), chosen(2), guarded(o), guarded(null)],
  new Box(inner).value === inner,
  three,
  log,
]
