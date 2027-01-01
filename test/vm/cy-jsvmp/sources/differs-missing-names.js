var out = []
try {
  out.push(notDeclared)
} catch (e) {
  out.push('ReferenceError')
}
try {
  out.push(null.missing)
} catch (e) {
  out.push('TypeError')
}
window.TEST_OUTPUT = out
