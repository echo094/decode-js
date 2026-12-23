// The built-ins the obfuscation's machinery captures for itself (an island interpreter's helpers, the
// wrappers' bound `call`): the source had none, so once the machinery is decoded and nothing reads
// one, its declaration goes, even where making the capture could throw. The stage that decodes the
// machinery marks each, and the unread stage reads the mark.

/** Marks the declarator `declarator` as a capture of machinery its caller decoded. */
export function markMachineryCapture(declarator) {
  declarator.id.extra = { ...declarator.id.extra, fymoduleMachinery: true }
}

/**
 * Whether the identifier `id` declares a capture of decoded machinery (its mark,
 * `extra.fymoduleMachinery`).
 */
export const isMachineryCapture = (id) => !!id?.extra?.fymoduleMachinery
