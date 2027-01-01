export default {
  name: 'loop-switch-and-finally-exits',
  protects:
    "A switch before a loop's last statement and the exits a finally reroutes or overrides read as their source.",
  files: {
    cells: [
      {
        sources: ['exits-overridden-by-finally', 'exits-through-outer-finally'],
        profile: 'baseline',
        seeds: [1],
      },
    ],
  },
  cases: {
    'exits-overridden-by-finally':
      'An exit whose finalizer never completes is written natively. Proved: the overridden exit in try-region.',
    'exits-through-outer-finally':
      'Tests in an inner try close inside it, never at an outer finalizer. Proved: the leaving routes in conditionals.',
  },
  proofs: [
    {
      claim: 'exits-overridden-by-finally',
      file: 'src/vm/switch/emit/try-region.js',
      find: '!this.state.reachablePcs.has(landing.startPc)',
      replace: 'false',
    },
    {
      claim: 'exits-through-outer-finally',
      file: 'src/vm/switch/statements/conditionals.js',
      find: 'finalizers.add(view.graph.byPc.get(record.target).id)',
      replace: '',
    },
  ],
}
