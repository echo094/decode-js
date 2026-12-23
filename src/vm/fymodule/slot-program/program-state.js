import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { declaresName, hostOccurrences } from '../host-names/host-names.js'
import { childNodes } from '../syntax/walks.js'
import { CaseBuilder } from './cases.js'

// What the frames' lowerings share: the slot each node names, the nodes naming a register, the
// frames' functions and labels, the catch parameters' registers, and the program's globals.

const { decline } = declines('fymodule-frontend')

// The names a program's top level declares.
function programDeclares(program) {
  const names = new Set()
  for (const statement of program.body) {
    if (
      t.isVariableDeclaration(statement) ||
      t.isFunctionDeclaration(statement)
    )
      for (const name of Object.keys(t.getBindingIdentifiers(statement)))
        names.add(name)
  }
  return names
}

/** The stage's state shared by every frame's lowering. */
export class SlotProgram {
  constructor(ast, record) {
    this.ast = ast
    this.record = record
    this.members = record.members
    this.parents = record.parents
    this.cases = new CaseBuilder()
    this.frameByNode = new Map(
      record.frames.map((frame) => [frame.node, frame]),
    )
    this.labels = new Map(
      record.frames.map((frame) => [frame.id, this.cases.label()]),
    )
    this.globals = programDeclares(ast.program)
    // Each frame's registers another frame captures.
    this.capturedRegisters = new Map(
      record.frames.map((frame) => [frame.id, new Set()]),
    )
    for (const frame of record.frames)
      for (const { frame: owner, register } of frame.captures)
        this.capturedRegisters.get(owner).add(register)
    // The nodes naming a register: each slot member and each frame's function below the root,
    // and every node around one up to the root.
    this.naming = new Set()
    for (const member of this.members.keys()) this.mark(member)
    for (const frame of record.frames)
      if (frame.node !== record.root) this.mark(frame.node)
    // Each catch parameter of a frame's own code is a register: its reads name it.
    this.catchReads = new Map()
    t.traverseFast(record.root, (node) => this.readCatch(node))
    // A frame's function carries its id, so a clone of it (a state's statements, specialized) is
    // the same frame's closure site; the tags go when the stage ends.
    for (const frame of record.frames)
      if (frame.node !== record.root)
        frame.node.extra = { ...frame.node.extra, fymoduleFrame: frame.id }
    // A try carries its catch register the same way, so every lowering of a clone of it uses that
    // register.
    for (const [node, { register }] of record.catches)
      node.extra = { ...node.extra, fymoduleCatch: register }
    this.adopted = new Set()
  }

  // `node` names a register, and so does every node around it up to the root.
  mark(node) {
    while (node && !this.naming.has(node)) {
      this.naming.add(node)
      if (node === this.record.root) break
      node = this.parents.get(node)
    }
  }

  // Removes the frame and catch tags.
  untag() {
    const nodes = [
      ...this.record.frames.map((frame) => frame.node),
      ...this.record.catches.keys(),
    ]
    for (const node of nodes) {
      const { fymoduleFrame, fymoduleCatch, ...rest } = node.extra ?? {}
      if (fymoduleFrame !== undefined || fymoduleCatch !== undefined)
        node.extra = rest
    }
  }

  // The register a try statement of a frame's own code (or a clone of one) holds its caught value
  // in.
  catchRegister(node) {
    const register = node.extra?.fymoduleCatch
    if (register === undefined)
      decline('slot-program-catch', 'A try outside the slot program record')
    return register
  }

  // A catch clause's parameter reads, by scope; a nested function reading one refuses.
  readCatch(node) {
    if (!t.isCatchClause(node) || !t.isIdentifier(node.param)) return
    if (this.catchReads.has(node)) return
    const reads = hostOccurrences(node, new Set([node.param.name])).filter(
      ({ node: found }) => found !== node.param,
    )
    if (reads.some(({ inFunction }) => inFunction))
      decline('slot-program-catch', 'A nested function reads a catch parameter')
    this.catchReads.set(
      node,
      reads.map(({ node: found }) => found),
    )
    for (const { node: found } of reads) this.mark(found)
  }

  // The slot a member `A[K]` names, its array found by scope from `at`: `{ frame, register }`, or
  // null.
  slotByScope(node, at) {
    if (
      !t.isMemberExpression(node) ||
      !node.computed ||
      !t.isNumericLiteral(node.property) ||
      !t.isIdentifier(node.object)
    )
      return null
    const { name } = node.object
    for (let scope = at; scope; scope = this.parents.get(scope))
      if (declaresName(scope, name)) {
        const frame = this.frameByNode.get(scope)
        const array = frame?.arrays.find((item) => item.name === name)
        return array
          ? { frame: frame.id, register: array.base + node.property.value }
          : null
      }
    return null
  }

  /**
   * Takes a node the walk made (a clone of the program's statements, specialized, or a statement
   * it wrote) into the program under `parent`: its slot members, catch reads and frame functions
   * are read as the program's own were.
   */
  adopt(root, parent) {
    if (this.adopted.has(root)) return
    this.adopted.add(root)
    if (!this.parents.has(root)) this.parents.set(root, parent)
    const nodes = []
    const visit = (node) => {
      nodes.push(node)
      for (const child of childNodes(node)) {
        if (!this.parents.has(child)) this.parents.set(child, node)
        visit(child)
      }
    }
    visit(root)
    for (const node of nodes) {
      const id = node.extra?.fymoduleFrame
      if (
        t.isFunction(node) &&
        id !== undefined &&
        !this.frameByNode.has(node)
      ) {
        this.frameByNode.set(node, this.record.frames[id])
        this.mark(node)
      }
      if (!this.members.has(node)) {
        const slot = this.slotByScope(node, node)
        if (slot) {
          this.members.set(node, slot)
          this.mark(node)
        }
      }
      this.readCatch(node)
    }
  }

  // The catch parameter of `clause` is register `register` of `frame`.
  bindCatch(clause, frame, register) {
    for (const read of this.catchReads.get(clause) ?? [])
      this.members.set(read, { frame: frame.id, register })
  }

  namesRegister(node) {
    return this.naming.has(node)
  }

  isFrame(node) {
    return this.frameByNode.has(node)
  }

  frameOf(node) {
    return this.frameByNode.get(node)
  }

  entryLabel(frame) {
    return this.labels.get(frame.id)
  }

  // Whether an identifier reads or writes no binding of the program: a global.
  isGlobal(identifier) {
    const { name } = identifier
    for (
      let node = this.parents.get(identifier);
      node;
      node = this.parents.get(node)
    )
      if (declaresName(node, name)) return false
    return !this.globals.has(name)
  }
}
