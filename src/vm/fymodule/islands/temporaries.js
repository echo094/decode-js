// The island programs' register temporaries, as the after-vm-switch stages read them.

/**
 * Whether `binding` is a temporary of the function at `fn`: a `let` of its own whose every use is
 * in `fn` itself, not in a function nested in it. The backend declares only registers so, and the
 * target declares no `let` of its own.
 */
export function isTemporary(binding, fn) {
  return (
    binding?.kind === 'let' &&
    binding.scope === fn.scope &&
    [...binding.referencePaths, ...binding.constantViolations].every(
      (use) => use.getFunctionParent() === fn,
    )
  )
}
