export default {
  name: 'loop-switch-and-finally-exits',
  protects:
    "A switch before a loop's last statement, a loop ending where the statement holding it ends, and the exits a finally reroutes or overrides read as their source.",
  files: {
    cells: [
      {
        sources: [
          'switch-before-loop-tail',
          'exits-overridden-by-finally',
          'exits-through-outer-finally',
          'loops-sharing-an-end',
        ],
        profile: 'baseline',
        seeds: [1],
      },
    ],
  },
  cases: {
    'switch-before-loop-tail':
      "A switch whose bodies run into a loop's last statement ends there. Proved: the clause test in switch-bodies.",
    'exits-overridden-by-finally':
      'An exit whose finalizer never completes is written natively. Proved: the overridden exit in try-region.',
    'exits-through-outer-finally':
      'Tests in an inner try close inside it, never at an outer finalizer. Proved: the leaving routes in conditionals.',
    'loops-sharing-an-end':
      'A loop that ends a case or the body of a loop ends where that statement does. Proved: the exit target in loop-region.',
  },
  indicators: {
    'switch-before-loop-tail': ['ifs', 'switches', 'labels', 'loops'],
    'loops-sharing-an-end': ['ifs', 'switches', 'labels', 'loops'],
  },
  proofs: [
    {
      claim: 'switch-before-loop-tail',
      file: 'src/vm/switch/statements/switch-bodies.js',
      find: 'if (!found || found.has(candidate) || this.inClause(candidate)) continue',
      replace: 'if (!found || found.has(candidate)) continue',
    },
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
    {
      claim: 'loops-sharing-an-end',
      file: 'src/vm/switch/emit/loop-region.js',
      find: 'const exitTargets = new Set([end])',
      replace:
        'const exitTargets = new Set([end].filter((id) => !context.loops.some((loop) => loop.exitTargets.has(id))))',
    },
  ],
}
