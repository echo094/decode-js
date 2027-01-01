function plain() {
  return this === window
}
var o = {
  v: 1,
  read: function () {
    return (() => this.v)()
  },
}
function Maker() {
  return { made: true }
}
var add = (value) => this.base + value
window.TEST_OUTPUT = [plain(), o.read(), new Maker().made, add.call({ base: 100 }, 5)]
