var readers = []
for (let i = 0; i < 3; i++) {
  readers.push(function () {
    return i
  })
}
window.TEST_OUTPUT = [readers[0](), readers[2]()]
