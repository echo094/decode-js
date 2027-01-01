function main() {
  function Point(x, y) {
    this.x = x
    this.y = y
  }
  Point.prototype.sum = function () {
    return this.x + this.y
  }
  var p = new Point(2, 3)
  return [p.sum(), p instanceof Point, new Date(0).getTime(), new RegExp('a', 'g').source]
}
window.TEST_OUTPUT = main()
