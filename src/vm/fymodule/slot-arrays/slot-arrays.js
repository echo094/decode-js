import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { dynamicScope, hostOccurrences } from '../host-names/host-names.js'
import { ownDeclarations } from '../syntax/walks.js'

// The program keeps its variables and its temporaries in slots of arrays, one per function
// (`v[k]`) and one for the outer function (`l[k]`). An array no code observes but through a literal
// index is a set of variables: the slot program reads each such array's members as registers, and
// the backend writes each slot as variables the stage marks; the stages after it read those marks.

const { decline } = declines('fymodule-frontend')

// The slot key of a member `A[<number>]`, or undefined.
const slotKey = (node) =>
  t.isMemberExpression(node) &&
  node.computed &&
  t.isNumericLiteral(node.property)
    ? node.property.value
    : undefined

// Each function of the program, outermost first.
function functionsOf(ast) {
  const found = []
  t.traverseFast(ast, (node) => {
    if (t.isFunction(node) && t.isBlockStatement(node.body)) found.push(node)
  })
  return found
}

// The declarators `A = [ … ]` in a function's own code, each with its declaration and whether that
// declaration stands in the function's body itself.
const arrayDeclarators = (owner) =>
  ownDeclarations(owner.body).flatMap((statement) =>
    statement.declarations
      .filter(({ id, init }) => t.isIdentifier(id) && t.isArrayExpression(init))
      .map((declarator) => ({
        declarator,
        statement,
        inBody: owner.body.body.includes(statement),
      })),
  )

/** A slot array candidate: `read()` admits it, or refuses when the array is observable otherwise. */
export class SlotArray {
  constructor(owner, { declarator, statement, inBody }) {
    this.owner = owner
    this.declarator = declarator
    this.statement = statement
    this.inBody = inBody
    this.name = declarator.id.name
  }

  // Every member `A[K]` of the owner's binding, `{ member, key, parent, field, inFunction }`, or a
  // refusal when the array is observable otherwise.
  read() {
    if (this.declarator.init.elements.length)
      decline('slot-array-elements', 'The array literal holds elements')
    if (
      !this.inBody ||
      !t.isVariableDeclaration(this.statement, { kind: 'var' })
    )
      decline(
        'slot-array-place',
        "The array is not a var of its function's own body",
      )
    if (dynamicScope(this.owner))
      decline(
        'slot-array-dynamic-scope',
        'A direct eval or with reads its names',
      )
    const members = []
    for (const found of hostOccurrences(this.owner, new Set([this.name]))) {
      const { node, parent, key, outer, inFunction } = found
      if (node === this.declarator.id) continue
      const slot = key === 'object' ? slotKey(parent) : undefined
      if (slot === undefined) {
        if (
          (t.isVariableDeclarator(parent) && key === 'id') ||
          t.isFunction(parent)
        )
          decline('slot-array-declaration', 'The name is declared again')
        decline(
          'slot-array-escapes',
          'The array is read other than by a literal index',
        )
      }
      const holder = outer.parent
      if (
        ((t.isCallExpression(holder) || t.isOptionalCallExpression(holder)) &&
          outer.key === 'callee') ||
        (t.isTaggedTemplateExpression(holder) && outer.key === 'tag')
      )
        decline('slot-array-this', 'A slot is called as a method of the array')
      if (t.isUnaryExpression(holder, { operator: 'delete' }))
        decline('slot-array-delete', 'A slot is deleted')
      members.push({
        member: parent,
        key: slot,
        parent: holder,
        field: outer.key,
        inFunction,
      })
    }
    this.beforeDeclaration(members)
    return members
  }

  // A member the owner's own code reaches before the array is made would throw there; one in a
  // nested function is not followed, so its read is admitted unproved.
  beforeDeclaration(members) {
    const own = new Set(
      members.filter((m) => !m.inFunction).map((m) => m.member),
    )
    const body = this.owner.body.body
    const { declarations } = this.statement
    const earlier = [
      ...body.slice(0, body.indexOf(this.statement)),
      ...declarations.slice(0, declarations.indexOf(this.declarator)),
    ]
    for (const node of earlier)
      t.traverseFast(node, (child) => {
        if (own.has(child))
          decline(
            'slot-array-before-declaration',
            'A slot is reached before the array is made',
          )
      })
  }
}

/**
 * Every slot array candidate of `ast`, outermost function first: each `A = [ … ]` declarator of a
 * function's own code that its function indexes by a literal somewhere, as a `SlotArray`.
 */
export function slotArrayCandidates(ast) {
  const found = []
  for (const owner of functionsOf(ast))
    for (const declared of arrayDeclarators(owner))
      // An array its function never indexes by a literal is no candidate.
      if (slotIndexed(owner, declared.declarator.id.name))
        found.push(new SlotArray(owner, declared))
  return found
}

// Whether the owner indexes its binding of `name` by a literal anywhere.
function slotIndexed(owner, name) {
  return hostOccurrences(owner, new Set([name])).some(
    ({ parent, key }) => key === 'object' && slotKey(parent) !== undefined,
  )
}

/**
 * Whether the identifier `id` declares a variable the slot program's backend wrote for a slot (its
 * mark, `extra.fymoduleSlot`).
 */
export const isSlotVariable = (id) => !!id?.extra?.fymoduleSlot

/**
 * Whether the identifier `id` declares a variable the slot program's backend wrote, a slot's or a
 * temporary's (its mark, `extra.fymoduleRegister`).
 */
export const isRegisterVariable = (id) => !!id?.extra?.fymoduleRegister

/**
 * Whether the identifier `id` is a catch parameter the slot program's backend wrote (its mark,
 * `extra.fymoduleCatch`).
 */
export const isCaughtError = (id) => !!id?.extra?.fymoduleCatch

/**
 * Whether the Babel binding `binding` is a variable of its function, as the stages after the slot
 * program read one (the host folds, the string stages, the unread stage): a `var`, or a `let` the
 * slot program's backend wrote (`extra.fymoduleRegister`, a slot's or a temporary's), declared at
 * its function body's top before any code of the function runs, so it holds a value as a `var` of
 * the function would.
 */
export const isFunctionVariable = (binding) =>
  binding?.kind === 'var' ||
  (binding?.kind === 'let' && isRegisterVariable(binding.identifier))

/**
 * Removes, from `owner`'s own body, the declarator of the slot variable `name` once no other
 * occurrence of it is left; a declaration left empty goes from its statement list. Returns whether
 * it was removed.
 */
export function dropUnusedSlotVariable(owner, name) {
  const occurrences = hostOccurrences(owner, new Set([name]))
  const declared = occurrences.filter(
    ({ node, parent, key }) =>
      t.isVariableDeclarator(parent) && key === 'id' && isSlotVariable(node),
  )
  if (declared.length !== 1 || occurrences.length !== 1) return false
  const [{ parent: declarator }] = declared
  let removed = false
  t.traverseFast(owner.body, (node) => {
    if (removed || !t.isVariableDeclaration(node)) return
    const at = node.declarations.indexOf(declarator)
    if (at < 0) return
    if (node.declarations.length > 1) {
      node.declarations.splice(at, 1)
      removed = true
    }
  })
  if (removed) return true
  const remove = (statements) => {
    const at = statements.findIndex(
      (s) => t.isVariableDeclaration(s) && s.declarations[0] === declarator,
    )
    if (at >= 0) statements.splice(at, 1)
    return at >= 0
  }
  t.traverseFast(owner.body, (node) => {
    if (removed) return
    if (t.isBlockStatement(node) || t.isProgram(node))
      removed = remove(node.body)
    else if (t.isSwitchCase(node)) removed = remove(node.consequent)
  })
  return removed
}
