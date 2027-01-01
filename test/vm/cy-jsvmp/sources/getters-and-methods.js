function main() {
  var o = {
    n: 5,
    get twice() {
      return this.n * 2
    },
    add(x) {
      return this.n + x
    },
  }
  return [o.twice, o.add(1)]
}
window.TEST_OUTPUT = main()
