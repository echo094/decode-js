// Preloaded into the encoder's process: Math.random becomes mulberry32 of CY_JSVMP_SEED, so an
// edition that draws randomness gives the same output for the same seed.
let state = Number(process.env.CY_JSVMP_SEED) >>> 0
Math.random = () => {
  state = (state + 0x6d2b79f5) >>> 0
  let t = state
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
