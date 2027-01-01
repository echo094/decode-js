const sameInstruction = (a, b) =>
  a.operation === b.operation ||
  JSON.stringify(a.operation) === JSON.stringify(b.operation)

/** Whether two runs of instructions are the same code. */
export const sameRun = (a, b) =>
  a.length === b.length &&
  a.every(
    (each, n) =>
      sameInstruction(each, b[n]) &&
      each.operands.every((operand, k) => operand === b[n].operands[k]),
  )
