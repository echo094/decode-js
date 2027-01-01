export default {
  name: 'loop-switch-and-finally-exits',
  protects:
    "A switch before a loop's last statement and the exits a finally reroutes or overrides read as their source.",
  files: {
    cells: [
      {
        sources: ['exits-overridden-by-finally'],
        profile: 'baseline',
        seeds: [1],
      },
    ],
  },
  cases: {
    'exits-overridden-by-finally':
      'An exit whose finalizer never completes is written natively. Proved: the overridden exit in try-region.',
  },
  proofs: [
    {
      claim: 'exits-overridden-by-finally',
      file: 'src/vm/switch/emit/try-region.js',
      find: '!this.state.reachablePcs.has(landing.startPc)',
      replace: 'false',
    },
  ],
}
