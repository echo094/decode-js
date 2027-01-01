var sum = 0
var pairs = []
for (var x of [1, 2, 3]) sum += x
for (var [k, v] of [['a', 1], ['b', 2]]) pairs.push(k + v)
window.TEST_OUTPUT = [sum, pairs]
