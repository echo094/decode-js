function main() {
  function Queue() {
    this.handlers = {}
    this.log = []
  }
  Queue.prototype.on = function (name, handler) {
    if (!this.handlers[name]) this.handlers[name] = []
    this.handlers[name].push(handler)
    return this
  }
  Queue.prototype.emit = function (name, value) {
    var list = this.handlers[name]
    if (!list) return false
    for (var i = 0; i < list.length; i++) {
      try {
        this.log.push(name + ':' + list[i].call(this, value))
      } catch (e) {
        this.log.push('failed ' + e.message)
      }
    }
    return true
  }
  var queue = new Queue()
  queue
    .on('add', function (v) {
      return v + this.log.length
    })
    .on('add', function (v) {
      if (v > 5) throw new Error('too big')
      return v * 2
    })
  var results = [queue.emit('add', 1), queue.emit('add', 9), queue.emit('none', 0)]
  return [queue.log, results]
}
window.TEST_OUTPUT = main()
