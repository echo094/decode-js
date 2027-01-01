var o = { a: { x: 1, y: 2 }, b: { z: 3 } }
var out = []
var holder = {}
for (var k in o) {
  for (var q in o[k]) {
    if (q == 'y') break
    out.push(k + q)
  }
  if (k == 'b') continue
  out.push('-')
}
for (holder.key in o) out.push(holder.key)
function last(object) {
  var read
  for (var name in object)
    read = function () {
      return name
    }
  return read()
}
out.push(last(o))
window.TEST_OUTPUT = out
for (var end in o);
