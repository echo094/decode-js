function tokenize(text) {
  var tokens = []
  var i = 0
  while (i < text.length) {
    var ch = text.charAt(i)
    if (ch === ' ') {
      i += 1
      continue
    }
    if (ch >= '0' && ch <= '9') {
      var number = ''
      while (i < text.length && text.charAt(i) >= '0' && text.charAt(i) <= '9') {
        number += text.charAt(i)
        i += 1
      }
      tokens.push({ type: 'number', value: parseInt(number, 10) })
      continue
    }
    switch (ch) {
      case '(':
      case ')':
        tokens.push({ type: 'paren', value: ch })
        break
      default:
        tokens.push({ type: 'operator', value: ch })
    }
    i += 1
  }
  return tokens
}
function evaluate(tokens) {
  var position = 0
  function primary() {
    var token = tokens[position]
    position += 1
    if (token.type === 'paren') {
      var inner = sum()
      position += 1
      return inner
    }
    return token.value
  }
  function product() {
    var left = primary()
    while (position < tokens.length && (tokens[position].value === '*' || tokens[position].value === '/')) {
      var operator = tokens[position].value
      position += 1
      var right = primary()
      left = operator === '*' ? left * right : left / right
    }
    return left
  }
  function sum() {
    var left = product()
    while (position < tokens.length && (tokens[position].value === '+' || tokens[position].value === '-')) {
      var operator = tokens[position].value
      position += 1
      var right = product()
      left = operator === '+' ? left + right : left - right
    }
    return left
  }
  return sum()
}
window.TEST_OUTPUT = [evaluate(tokenize('2 + 3 * (7 - 4) / 9')), evaluate(tokenize('12*(3+4)')), tokenize('(1').length]
