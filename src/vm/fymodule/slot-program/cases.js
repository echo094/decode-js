// The slot program's cases: one PC space for the whole program (a model's PCs are unique across
// its functions), each case `{ pc, nextPc: pc + 1, operation }` laid out in order, and labels for
// the targets a jump, a branch or a closure names before they are laid out.

/** A position a case will take; its `pc` is set where it is placed. */
export class Label {
  constructor() {
    this.pc = null
  }
}

export class CaseBuilder {
  constructor() {
    this.nextPc = 0
    this.patches = []
  }

  // A case list of one function.
  begin() {
    const cases = []
    this.cases = cases
    return cases
  }

  emit(operation) {
    const pc = this.nextPc++
    this.cases.push({ pc, nextPc: pc + 1, operation })
    return pc
  }

  label() {
    return new Label()
  }

  // The label takes the next case's PC.
  place(label) {
    label.pc = this.nextPc
  }

  // An operation whose `field` names `label`'s PC, set once every case is laid out.
  emitTo(label, operation, field = 'target') {
    this.patches.push({ label, operation, field })
    return this.emit(operation)
  }

  jump(label) {
    return this.emitTo(label, { kind: 'jump', target: null })
  }

  branch(condition, when, label) {
    return this.emitTo(label, { kind: 'branch', condition, when, target: null })
  }

  // Sets every label's PC in the operations that name it.
  patch() {
    for (const { label, operation, field } of this.patches) {
      if (label.pc === null) throw new Error('A label was never placed')
      operation[field] = label.pc
    }
    this.patches = []
  }
}
