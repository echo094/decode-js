var log = []
function returned(early) {
  try {
    if (early) return 1
    log.push('body')
  } finally {
    return 2
  }
}
function broken() {
  for (var i = 0; i < 3; i += 1) {
    try {
      log.push(i)
      if (i == 0) break
      log.push('rest')
    } finally {
      return 'from ' + i
    }
  }
  return 'after'
}
function continued() {
  var i = 0
  while (i < 3) {
    i += 1
    try {
      log.push(i)
      if (i == 1) break
      log.push('rest')
    } finally {
      continue
    }
  }
  return 'after'
}
function thrown() {
  try {
    return 1
  } finally {
    throw 'finally'
  }
}
function nested() {
  try {
    try {
      return 1
    } finally {
      log.push('inner')
    }
  } finally {
    return 3
  }
}
function caught(fail) {
  try {
    if (fail) throw 'e'
    return 'body'
  } catch (e) {
    return e
  } finally {
    return 'finally'
  }
}
log.push(returned(true), returned(false), broken(), nested(), continued())
try {
  thrown()
} catch (e) {
  log.push(e)
}
log.push(caught(true), caught(false))
window.TEST_OUTPUT = log
