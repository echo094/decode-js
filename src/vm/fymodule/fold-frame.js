import * as t from '@babel/types'
import {
  alwaysReaches,
  commutes,
  effects,
  evaluatedBefore,
} from './fold-order.js'
import { isTemporary } from './islands/temporaries.js'
import { isFunctionVariable } from './slot-arrays/slot-arrays.js'
import { nodesUnder } from './syntax/walks.js'

// The function a fold of temporaries reads, shared by the read-once fold and the copy fold: its
// nodes' order, which bindings are its temporaries, and whether a value may move past what runs
// between its write and its use.

// The nodes of `root` in pre-order, each with its index: the order they stand in the source. The
// program's nodes carry no source positions, so the order is read from the tree as it is now.
export function preorder(root) {
  const index = new Map()
  t.traverseFast(root, (node) => index.set(node, index.size))
  return index
}

// The function the pass is in, as the fold reads it: `kind` (`'register'` or `'host'`), the
// function's path, its nodes' pre-order and whether it mentions `arguments`.
export class Frame {
  constructor(kind, fn) {
    this.kind = kind
    this.fn = fn
    this.index = preorder(fn.node)
    this.mentionsArguments = nodesUnder(fn.node).some((node) =>
      t.isIdentifier(node, { name: 'arguments' }),
    )
  }

  // Whether `binding` is a temporary of this frame's kind: a register (`isTemporary`), or a
  // variable of the function (`isFunctionVariable`: a `var`, or a backend `let`, a slot's or a
  // temporary's) no nested function uses.
  holds(binding) {
    if (this.kind === 'register') return isTemporary(binding, this.fn)
    return (
      isFunctionVariable(binding) &&
      binding.scope === this.fn.scope &&
      [...binding.referencePaths, ...binding.constantViolations].every(
        (use) => use.getFunctionParent() === this.fn,
      )
    )
  }

  // Whether X, the value of `write`, may run after the units `between` (the expressions the write's
  // unit and the use stand apart by) and after what `head` evaluates before `read`: past the use's
  // part, a register's may (the compiler's order is JavaScript's) and a host value's where the two
  // commute; past the units between, either kind's only where X commutes with them.
  ordered(write, head, read, between) {
    const { fn, mentionsArguments } = this
    const value = () =>
      effects([write.node.right], write.scope, fn, mentionsArguments)
    if (this.kind === 'register')
      return (
        alwaysReaches(head, read.node) &&
        (!between.length ||
          commutes(
            value(),
            effects(between, read.scope, fn, mentionsArguments),
          ))
      )
    const before = evaluatedBefore(head, read.node)
    if (!before) return false
    return commutes(
      value(),
      effects([...between, ...before], read.scope, fn, mentionsArguments),
    )
  }
}
