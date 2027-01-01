var log = []
var o = { n: 0, l: [1] }
var i = 0
function see() {
  log.push(i)
  return i
}
if (i) log.push('no')
i++
if (i) {
  log.push('yes')
} else log.push('else')
i++
while (i++ < 4) log.push(i)
do {
  log.push(i--)
} while (i-- > 2)
var sums = i++ + i++
var list = [i++, i, i++]
var arm = i++ ? i++ : i--
var calls = [see(), i++, see(), o.n + i++]
var logical = o.n++ || (o.n++ && o.n++)
switch (i++) {
  default:
    log.push(i)
}
function parameter(p) {
  p++
  p++
  return p++
}
function both(p) {
  var q = p++
  q++
  return [p, q, p++ + q++]
}
for (var k = 0; k < 3; k++) {
  if (k) {
    try {
      throw k
    } catch (e) {
      if (e > 1) break
      log.push(e)
    }
  }
}
o.l[0]++
window.TEST_OUTPUT = [log, i, sums, list, arm, calls, logical, o, parameter(1), both(3), k]
