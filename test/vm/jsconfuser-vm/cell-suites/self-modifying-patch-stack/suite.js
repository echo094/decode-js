export default {
  name: 'self-modifying-patch-stack',
  protects:
    'Under every added-opcode stage, a PATCH header whose region does not decrypt to whole instructions ends the code scan as storage instead of declining. Proved: the patch-ciphertext storage end in analyze-self-modifying-regions.',
  files: {
    cells: [
      {
        sources: ['finalizer-saved-closure'],
        profile:
          'selfModifying+aliasedOpcodes+macroOpcodes+specializedOpcodes+antiInstrumentation',
        seeds: [232],
      },
      {
        sources: ['composition-loop-dependent-calls'],
        profile: 'selfModifying',
        seeds: [2865523],
        protects:
          "A junk block's random last word is PATCH, and its operands have a decoy's shape but name code: storage starts at it.",
      },
    ],
  },
  proofs: [
    {
      claim: 'self-modifying-patch-stack',
      file: 'src/vm/jsconfuser-vm/normalize/analyze-self-modifying-regions.js',
      find: "if (!step.ok) return { unparsed: 'patch-ciphertext' }",
      replace: '',
    },
    {
      claim: 'A PATCH word in junk that names proved code does not lower the storage bound.',
      file: 'src/vm/jsconfuser-vm/normalize/analyze-self-modifying-regions.js',
      find: 'if (Math.min(destPc, sourceStart) < this.provedCodeEnd(pc)) {',
      replace: 'if (false) {',
    },
  ],
}
