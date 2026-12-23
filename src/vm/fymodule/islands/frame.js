import * as t from '@babel/types'
import { declaresName } from '../host-names/host-names.js'
import { childNodes } from '../syntax/walks.js'

// An island's frame, read from what its interpreter does: the PC its prologue sets from the
// parameter, and from the closure body (the function that re-enters the interpreter) the names
// a call frame sets before the run and the flags it tests after; from the interpreter's catch,
// the signal tags.

const flatten = (node) =>
  t.isSequenceExpression(node) ? node.expressions.flatMap(flatten) : [node]

// The expressions statements run, sequences spread, declarators as assignments.
function expressionsOf(statements) {
  return statements.flatMap((s) => {
    if (t.isExpressionStatement(s)) return flatten(s.expression)
    if (t.isVariableDeclaration(s))
      return s.declarations
        .filter((d) => d.init)
        .map((d) => t.assignmentExpression('=', d.id, d.init))
    return []
  })
}

const unwrap = (node) => (t.isAssignmentExpression(node) ? node.right : node)

// A call `call(<interpreter>, this, …)` through the bound-call helper, not shadowed in `scopes`.
function runsInterpreter(expression, interpreter, names, scopes) {
  const node = unwrap(expression)
  if (!t.isCallExpression(node) || !t.isIdentifier(node.callee)) return false
  const name = node.callee.name
  if (scopes.some((fn) => declaresName(fn, name))) return false
  const callee = names.resolve(name)
  return (
    callee.kind === 'helper' &&
    callee.meaning.kind === 'call' &&
    t.isIdentifier(unwrap(node.arguments[0]), { name: interpreter.id?.name }) &&
    t.isThisExpression(node.arguments[1])
  )
}

// The closure body: a parameterless function inside the interpreter whose own statements run the
// interpreter, and the function that makes it.
function findClosure(interpreter, names) {
  const found = []
  const visit = (node, around) => {
    if (!node || typeof node.type !== 'string') return
    const inner = t.isFunction(node) ? [...around, node] : around
    if (t.isFunction(node) && node !== interpreter && !node.params.length) {
      const runAt = node.body.body.findIndex((s) =>
        expressionsOf([s]).some((e) =>
          runsInterpreter(e, interpreter, names, inner.slice(1)),
        ),
      )
      if (runAt !== -1)
        found.push({ closure: node, maker: around.at(-1), runAt })
    }
    for (const child of childNodes(node)) visit(child, inner)
  }
  visit(interpreter.body, [interpreter])
  return found
}

// The maker's locals made by the copy helper: the new frame's scope.
function scopeCopies(maker, names) {
  const copies = new Set()
  for (const s of maker?.body.body ?? []) {
    if (!t.isVariableDeclaration(s)) continue
    for (const d of s.declarations) {
      const callee = t.isCallExpression(d.init) && d.init.callee
      if (
        t.isIdentifier(callee) &&
        names.resolve(callee.name).meaning?.kind === 'copy'
      )
        copies.add(d.id.name)
    }
  }
  return copies
}

// The role an owner name `name = right` takes in a new frame, or null.
function frameRole(right, locals, copies) {
  if (t.isArrayExpression(right) && !right.elements.length) return 'registers'
  if (!t.isIdentifier(right)) return t.isLiteral(right) ? 'reset' : null
  if (t.isIdentifier(locals.get(right.name), { name: 'arguments' }))
    return 'arguments'
  return copies.has(right.name) ? 'scope' : null
}

// The names a frame sets before the run: registers (`[]`), arguments (the closure's own
// `arguments`), the scope (a copy the maker made), resets (literals); the stacks it pushes onto.
function frameNames(closure, maker, runAt, names) {
  const roles = { frameStacks: [], reset: [], resetValues: {} }
  const locals = new Map()
  for (const s of closure.body.body)
    if (t.isVariableDeclaration(s))
      for (const d of s.declarations) locals.set(d.id.name, d.init)
  const copies = scopeCopies(maker, names)
  for (const e of expressionsOf(closure.body.body.slice(0, runAt))) {
    if (t.isCallExpression(e) && t.isIdentifier(e.callee)) {
      const pushes = names.resolve(e.callee.name).meaning?.kind === 'push'
      if (pushes && t.isIdentifier(e.arguments[0]))
        roles.frameStacks.push(e.arguments[0].name)
      continue
    }
    const sets =
      t.isAssignmentExpression(e, { operator: '=' }) &&
      t.isIdentifier(e.left) &&
      !locals.has(e.left.name) &&
      names.resolve(e.left.name).kind === 'own'
    const role = sets && frameRole(e.right, locals, copies)
    if (role === 'reset') {
      roles.reset.push(e.left.name)
      roles.resetValues[e.left.name] = e.right.value
    } else if (role) roles[role] = e.left.name
  }
  return roles
}

// The flags the closure tests after the run: `if (F) return …` and `if (F) throw …`.
function frameFlags(closure, runAt, roles) {
  for (const s of closure.body.body.slice(runAt + 1)) {
    if (!t.isIfStatement(s) || !t.isIdentifier(s.test)) continue
    const first = t.isBlockStatement(s.consequent)
      ? s.consequent.body[0]
      : s.consequent
    if (t.isReturnStatement(first)) roles.returnFlag = s.test.name
    if (t.isThrowStatement(first)) roles.exceptionFlag = s.test.name
  }
}

// The interpreter's catch: the names its tests compare the caught signal's `t` with.
function signalTags(interpreter) {
  let tags = null
  t.traverseFast(interpreter.body, (node) => {
    if (tags || !t.isCatchClause(node) || !t.isIdentifier(node.param)) return
    const found = []
    t.traverseFast(node.body, (m) => {
      if (!t.isBinaryExpression(m, { operator: '==' })) return
      const left = unwrap(m.left)
      const reads =
        t.isMemberExpression(left) &&
        t.isIdentifier(left.object, { name: node.param.name }) &&
        t.isIdentifier(left.property, { name: 't' })
      const right = unwrap(m.right)
      if (reads && t.isIdentifier(right)) found.push(right.name)
    })
    if (found.length) tags = found
  })
  return tags ?? []
}

/**
 * The frame roles of an island, or `{ refusal }`: `{ pc, registers, arguments, scope, reset,
 * frameStacks, returnFlag, exceptionFlag, returnTag, otherTags, closures }`, `closures` each
 * `{ closure, maker }`. `names` is
 * the island's `IslandNames`.
 */
export function readFrame(island, names) {
  const fn = island.interpreter
  const param = fn.params[0]?.name
  const loopAt = fn.body.body.findIndex((s) => t.isWhileStatement(s))
  let pc = null
  for (const e of expressionsOf(fn.body.body.slice(0, loopAt)))
    if (t.isAssignmentExpression(e) && t.isIdentifier(e.right, { name: param }))
      pc = t.isIdentifier(e.left) ? e.left.name : null
  // The closure bodies show a call frame's roles; every one must show the same roles, and an
  // island with none is refused.
  const closures = findClosure(fn, names)
  if (!closures.length) return { refusal: 'island-frame', missing: ['closure'] }
  const read = closures.map(({ closure, maker, runAt }) => {
    const shown = frameNames(closure, maker, runAt, names)
    frameFlags(closure, runAt, shown)
    return shown
  })
  const roles = read[0]
  if (read.some((other) => JSON.stringify(other) !== JSON.stringify(roles)))
    return { refusal: 'island-frame-closures' }
  const [returnTag, ...otherTags] = signalTags(fn)
  Object.assign(roles, {
    pc,
    returnTag,
    otherTags,
    closures: closures.map(({ closure, maker }) => ({ closure, maker })),
  })
  const required = [
    'pc',
    'registers',
    'arguments',
    'scope',
    'returnFlag',
    'exceptionFlag',
    'returnTag',
  ]
  const missing = required.filter((role) => !roles[role])
  return missing.length ? { refusal: 'island-frame', missing } : roles
}
