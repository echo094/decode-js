// The built-in names: strings a source writes as literals where it reads them, because they name
// something of the environment, a `typeof` result, a global, a member or an event. A name enters
// when a decoded sample shows it read in several places through a name written once, and it names
// one of those; a string the program makes up (a default value, its own event type) stays out,
// whatever member of the environment it happens to match.

// Every result `typeof` gives.
const TYPEOF_RESULTS = [
  'bigint',
  'boolean',
  'function',
  'number',
  'object',
  'string',
  'symbol',
  'undefined',
]

// Globals of a browser page.
const GLOBALS = ['RTCPeerConnection', 'Reflect']

// Members of the language's and the browser's objects.
const MEMBERS = [
  'body',
  'charAt',
  'platform',
  'plugins',
  'replace',
  'storage',
  'toString',
  'touches',
  'webdriver',
]

// Events a browser dispatches.
const EVENTS = ['mousedown', 'visibilitychange']

const NAMES = new Set([...TYPEOF_RESULTS, ...GLOBALS, ...MEMBERS, ...EVENTS])

/** Whether `value` is a built-in name. */
export const builtinName = (value) => NAMES.has(value)
