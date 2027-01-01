function add(x, y) {
  var low = (x & 65535) + (y & 65535)
  return (((x >> 16) + (y >> 16) + (low >> 16)) << 16) | (low & 65535)
}
function rotate(n, count) {
  return (n << count) | (n >>> (32 - count))
}
function toWords(text) {
  var words = []
  for (var i = 0; i < text.length * 8; i += 8) words[i >> 5] |= (text.charCodeAt(i / 8) & 255) << i % 32
  words[(text.length * 8) >> 5] |= 128 << (text.length * 8) % 32
  words[(((text.length * 8 + 64) >>> 9) << 4) + 14] = text.length * 8
  return words
}
var shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
function digest(words) {
  var a = 1732584193
  var b = -271733879
  var c = -1732584194
  var d = 271733878
  for (var start = 0; start < words.length; start += 16) {
    var before = [a, b, c, d]
    for (var i = 0; i < 64; i++) {
      var round = i >> 4
      var mix
      var index
      if (round === 0) {
        mix = (b & c) | (~b & d)
        index = i
      } else if (round === 1) {
        mix = (d & b) | (~d & c)
        index = (5 * i + 1) % 16
      } else if (round === 2) {
        mix = b ^ c ^ d
        index = (3 * i + 5) % 16
      } else {
        mix = c ^ (b | ~d)
        index = (7 * i) % 16
      }
      var constant = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0
      var next = add(add(a, mix), add(constant, words[start + index] | 0))
      a = d
      d = c
      c = b
      b = add(b, rotate(next, shifts[round * 4 + (i % 4)]))
    }
    a = add(a, before[0])
    b = add(b, before[1])
    c = add(c, before[2])
    d = add(d, before[3])
  }
  return [a, b, c, d]
}
function md5(text) {
  var words = digest(toWords(text))
  var out = ''
  for (var i = 0; i < 16; i++) {
    var byte = (words[i >> 2] >>> ((i % 4) * 8)) & 255
    out += (byte < 16 ? '0' : '') + byte.toString(16)
  }
  return out
}
window.TEST_OUTPUT = [md5(''), md5('abc'), md5('message digest')]
