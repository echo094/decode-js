// Preloaded into the encoder's process. jiamian rewrites its interpreter 300 times with one function
// of the text alone, and after a few passes the text no longer changes. A pass that is given the
// text the previous one returned unchanged would return it again, so it is returned at once: the
// output is the same, without the minute the other passes take.
const Module = require('node:module')
const path = require('node:path')

const load = Module._load
const wrapped = new WeakSet()

Module._load = function (request, ...rest) {
  const loaded = load.call(this, request, ...rest)
  if (path.basename(request, '.js') !== 'tosanyuan' || wrapped.has(loaded)) return loaded
  const pass = loaded.tosanyuan
  let settled
  loaded.tosanyuan = (text) => {
    if (text === settled) return text
    const result = pass(text)
    if (result === text) settled = text
    return result
  }
  wrapped.add(loaded)
  return loaded
}
