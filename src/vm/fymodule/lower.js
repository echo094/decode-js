import * as t from '@babel/types'
import { VM_SWITCH_SCHEMA } from '../switch/model/model.js'
import { StateWalk } from './dispatcher/state-walk.js'

// A flattened loop as a region model (schema v2), by the shared state walk: opaque runs as
// `js-block`s, each value the walk tests as an `expression` into a fresh register, the loop's one
// exit as the region's `leave`.

class RegionSink {
  constructor() {
    this.cases = []
    this.registers = 0
  }

  get nextPc() {
    return this.cases.length
  }

  emit(operation) {
    const pc = this.cases.length
    this.cases.push({ pc, nextPc: pc + 1, operation })
    return pc
  }

  run(statements) {
    this.emit({ kind: 'js-block', statements })
  }

  value(node) {
    const destination = this.temporary()
    this.emit({
      kind: 'assign',
      destination,
      value: { kind: 'expression', node: t.cloneNode(node, true) },
    })
    return destination
  }

  temporary() {
    return this.registers++
  }

  exit() {
    return this.emit({ kind: 'leave' })
  }

  model(startPc) {
    const registerCount = this.registers
    return {
      schemaVersion: VM_SWITCH_SCHEMA,
      storage: {
        kind: 'register-machine',
        functions: [{ id: 0, registerCount, captureCount: 0 }],
      },
      functions: {
        functions: [
          {
            id: 0,
            startPc,
            regCount: registerCount,
            paramCount: 0,
            captureCount: 0,
            hasRest: false,
          },
        ],
      },
      instructionsByFunction: new Map([[0, this.cases]]),
      instructionCount: this.cases.length,
    }
  }
}

/**
 * The region model of a flattened loop's dispatcher, or a refusal. `exitLabels` are the labels
 * around the loop that end where the loop ends, so breaking one is the loop's own exit.
 */
export function lowerRegion(dispatcher, exitLabels = new Set()) {
  const sink = new RegionSink()
  const startPc = new StateWalk(dispatcher, exitLabels, sink).build()
  return sink.model(startPc)
}
