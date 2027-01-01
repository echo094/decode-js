import { ensureEncoder } from '../../../../scripts/cy-jsvmp-cells/encoder.mjs'

// Vitest global setup: test files run in parallel, so the one encoder checkout is cloned and checked
// before they start.
export default function setup() {
  ensureEncoder()
}
