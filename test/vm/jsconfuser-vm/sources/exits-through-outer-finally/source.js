var log = []
var i = 0
while (i < 5) {
  i += 1
  try {
    try {
      if (i == 2) continue
      if (i == 4) break
      log.push('body' + i)
    } catch (e) {
      log.push('unused')
    }
  } finally {
    log.push('finally' + i)
  }
}
var j = 0
while (j < 5) {
  j += 1
  try {
    throw j
  } catch (e) {
    if (j == 2) continue
    if (j == 4) break
    log.push('caught' + e)
  } finally {
    log.push('finally' + j)
  }
}
var k = 0
while (k < 5) {
  k += 1
  try {
    try {
      if (k == 2) continue
      if (k == 4) continue
      log.push('body' + k)
    } catch (e) {
      log.push('unused')
    }
  } finally {
    log.push('finally' + k)
  }
}
function leaves(at) {
  var n = 0
  while (n < 3) {
    n += 1
    try {
      try {
        if (n == at) return 'left'
        log.push('try' + n)
      } catch (e) {
        log.push('unused')
      }
    } finally {
      log.push('finally' + n)
    }
    if (n == 1) for (var o = 0; o < 1; o += 1) log.push('first')
    else {
      try {
        log.push('later')
      } catch (e) {
        log.push('unused')
      }
    }
    log.push('last')
  }
  return 'end'
}
function returns(which) {
  try {
    try {
      if (which == 1) return 'one'
      if (which == 2) return 'two'
      log.push('neither')
    } catch (e) {
      log.push('unused')
    }
  } finally {
    log.push('finally')
  }
  return 'end'
}
log.push(returns(0), returns(1), returns(2), leaves(0), leaves(2))
window.TEST_OUTPUT = log
