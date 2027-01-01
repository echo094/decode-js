var o = { a: 1, 'b c': 2, 3: 4, inner: { list: [1, [2, 3]] } }
var key = 'a'
o.d = o[key] + o['b c']
delete o.a
o.inner.list[1][0] = 7
window.TEST_OUTPUT = [o, 'a' in o, o.inner.list.length]
