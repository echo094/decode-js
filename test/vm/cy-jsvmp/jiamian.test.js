// Programs encoded by the edition that obfuscates its interpreter on every run. It compiles with the code of
// jiajianbian.js, which takes more programs, and gives every program of one seed the same interpreter.
import { testEdition } from './support/editions.js'

// `**` is the one operation jiajianbian.js has no number for.
testEdition('jiamian', ['differs-finally-exits', 'differs-operators'])
