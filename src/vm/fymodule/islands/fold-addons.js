import * as t from '@babel/types'
import { isTemporary } from './temporaries.js'
import { nodesUnder } from '../syntax/walks.js'

// After vm-switch: the island compiler's add-ons removed from its programs, where they reach only
// the compiler's own values. The compiler builds an array literal of the source through a register
// and pushes (`r = []; e(r, x); T = r`), constructs as the interpreter does
// (`new (bind.apply(F, [null, ...args]))()`), calls a method it read into a register through the
// interpreter's `apply` (`f = r[k]; a(f, r, [x])`), writes registers nothing reads, and returns a register
// nothing receives. Each is written as the source expression; the helpers are known by what the
// prelude proved, and a name counts only where it is the prelude's own binding.

// The prelude's meaning of `node` read in `scope`, or null.
function preludeMeaning(scope, node, prelude) {
  if (!t.isIdentifier(node)) return null
  const binding = scope.getBinding(node.name)
  if (!binding || binding.scope.block !== prelude.top) return null
  return prelude.helpers.get(node.name) ?? null
}

const builtin = (meaning, name) =>
  meaning?.kind === 'builtin' && meaning.name === name

const plainArray = (node) =>
  t.isArrayExpression(node) &&
  node.elements.every((e) => e && !t.isSpreadElement(e))

const mentions = (nodes, name) =>
  nodes.some((node) =>
    nodesUnder(node).some((n) => t.isIdentifier(n, { name })),
  )

// The values `statement` pushes onto the array in `name` through the prelude's push, or null:
// `e(r, x…)` (push bound to take its receiver first) or `a(sl, r, [x…])` (apply of push).
function pushedOnto(statement, name, scope, prelude) {
  if (!t.isExpressionStatement(statement)) return null
  const call = statement.expression
  if (!t.isCallExpression(call)) return null
  const helper = preludeMeaning(scope, call.callee, prelude)
  const [first, second, third, ...rest] = call.arguments
  let values = null
  if (helper?.kind === 'push' && t.isIdentifier(first, { name }))
    values = call.arguments.slice(1)
  else if (
    helper?.kind === 'apply' &&
    !rest.length &&
    builtin(preludeMeaning(scope, first, prelude), 'Array.prototype.push') &&
    t.isIdentifier(second, { name }) &&
    plainArray(third)
  )
    values = third.elements
  if (!values || values.some((v) => t.isSpreadElement(v))) return null
  return mentions(values, name) ? null : values
}

// The pushes right after `statement` (`r = [a];`) onto `r` merged into its literal; returns how many.
function mergeInto(statement, array, name, prelude) {
  let merged = 0
  for (;;) {
    const next = statement.getSibling(statement.key + 1)
    const values = next.node && pushedOnto(next.node, name, next.scope, prelude)
    if (!values) return merged
    array.elements.push(...values)
    next.remove()
    merged++
  }
}

// `r = [a]; push(r, x);` as `r = [a, x];`: the push the prelude captured, onto an array only the
// register holds, adds what the literal would hold, evaluated in the same order; its value (the
// length) is unread. Returns how many pushes were merged.
function mergePushes(fn, prelude) {
  let merged = 0
  for (const binding of Object.values(fn.scope.bindings)) {
    if (!isTemporary(binding, fn)) continue
    for (const write of binding.constantViolations) {
      const assignment = write.node
      const statement = write.parentPath
      if (
        t.isAssignmentExpression(assignment, { operator: '=' }) &&
        plainArray(assignment.right) &&
        statement.isExpressionStatement() &&
        statement.listKey != null
      )
        merged += mergeInto(
          statement,
          assignment.right,
          binding.identifier.name,
          prelude,
        )
    }
  }
  return merged
}

// `new (a(dl, F, [this, ...args]))()` as `new F(...args)`: `new` of a function bound by the
// prelude's `Function.prototype.bind` constructs its target with the bound arguments, `this`
// ignored; F, then the arguments, are evaluated in the same order. Returns how many were written.
function constructs(fn, prelude) {
  let written = 0
  fn.traverse({
    Function(inner) {
      inner.skip()
    },
    NewExpression(path) {
      const { callee, arguments: args } = path.node
      if (args.length || !t.isCallExpression(callee)) return
      const [bind, target, bound, ...rest] = callee.arguments
      if (rest.length || !plainArray(bound) || !bound.elements.length) return
      if (!t.isLiteral(bound.elements[0])) return
      if (preludeMeaning(path.scope, callee.callee, prelude)?.kind !== 'apply')
        return
      if (
        !builtin(
          preludeMeaning(path.scope, bind, prelude),
          'Function.prototype.bind',
        )
      )
        return
      path.replaceWith(t.newExpression(target, bound.elements.slice(1)))
      written++
    },
  })
  return written
}

// `a(r[k], r, [...args])` as `r[k](...args)`, `r` a register: the interpreter's call of a method an
// earlier instruction read off `r`. Both read `r`, then the method, then the arguments, and call
// the method with `r` as `this`; neither names a built-in. It runs before the fold copies a host
// slot held in `r` to both reads, so the slot is read once, as the island read it. Returns how
// many were written.
function methodCalls(fn, prelude) {
  let written = 0
  fn.traverse({
    Function(inner) {
      inner.skip()
    },
    CallExpression(path) {
      const [method, receiver, args, ...rest] = path.node.arguments
      if (rest.length || !plainArray(args)) return
      if (!t.isMemberExpression(method) || !t.isIdentifier(receiver)) return
      if (!t.isIdentifier(method.object, { name: receiver.name })) return
      if (!isTemporary(path.scope.getBinding(receiver.name), fn)) return
      if (
        preludeMeaning(path.scope, path.node.callee, prelude)?.kind !== 'apply'
      )
        return
      path.replaceWith(t.callExpression(method, args.elements))
      written++
    },
  })
  return written
}

// Whether `node` is a literal: a template only without expressions, which would run code.
const literal = (node) =>
  t.isLiteral(node) && !(t.isTemplateLiteral(node) && node.expressions.length)

// Whether the lexical `binding` (`let`, a class declaration's among them, or `const`) is
// initialized wherever the read at `path` runs: the read stands after the declaration's statement
// in the same statement list, in the same function, and the list is no `switch` case's, which a
// jump can enter past the declaration. A read before its declaration throws. A catch clause's
// parameter (a `let` to Babel) is initialized throughout its clause.
function initializedAt(path, binding) {
  if (binding.path.isCatchClause()) return true
  const declaration = binding.path.isVariableDeclarator()
    ? binding.path.parentPath
    : binding.path
  if (!Array.isArray(declaration.container)) return false
  if (declaration.parentPath.isSwitchCase()) return false
  for (let p = path; p; p = p.parentPath) {
    if (p.container === declaration.container) return p.key > declaration.key
    if (p.isFunction()) return false
  }
  return false
}

/**
 * Whether evaluating the expression at `path` runs nothing: a literal (a template only without
 * expressions), `void` of one, a function made, a name bound and initialized wherever it is read
 * (a lexical binding only after its declaration; an import never, as its module may not have run).
 */
export function inert(path) {
  const { node } = path
  if (literal(node) || t.isFunctionExpression(node)) return true
  if (t.isUnaryExpression(node, { operator: 'void' }))
    return literal(node.argument)
  if (!t.isIdentifier(node)) return false
  const binding = path.scope.getBinding(node.name)
  if (!binding || binding.kind === 'module') return false
  if (binding.kind !== 'let' && binding.kind !== 'const') return true
  return initializedAt(path, binding)
}

// A register write nothing reads: its value kept as a statement where it could run code, else
// dropped. Returns how many writes went.
function deadWrites(fn) {
  let dropped = 0
  for (const binding of Object.values(fn.scope.bindings)) {
    if (!isTemporary(binding, fn) || binding.referencePaths.length) continue
    for (const write of binding.constantViolations) {
      const statement = write.parentPath
      if (!t.isAssignmentExpression(write.node, { operator: '=' })) continue
      if (!statement.isExpressionStatement()) continue
      if (inert(write.get('right'))) statement.remove()
      else statement.replaceWith(t.expressionStatement(write.node.right))
      dropped++
    }
  }
  return dropped
}

// Whether a call of `path` is the whole expression of a statement.
const statementCall = (path) =>
  path.parentPath.isCallExpression() &&
  path.parentPath.node.callee === path.node &&
  path.parentPath.parentPath.isExpressionStatement()

// Whether every call of the function at `fn` is a whole expression statement: an expression called
// in place, or a declaration whose name is only ever so called and never assigned.
function valueUnread(fn) {
  if (fn.isFunctionExpression()) return statementCall(fn)
  if (!fn.isFunctionDeclaration()) return false
  const binding = fn.parentPath.scope.getBinding(fn.node.id.name)
  return (
    binding?.path === fn &&
    !binding.constantViolations.length &&
    binding.referencePaths.every(statementCall)
  )
}

// The final `return X;` of a function whose value no call reads, X a register's value (not the
// backend's own `void 0`): nothing receives it, so X stays as a statement where it could run
// code, else goes. Returns 1 when the return went, else 0.
function unreadReturn(fn) {
  if (!valueUnread(fn)) return 0
  const body = fn.get('body.body')
  const last = body[body.length - 1]
  if (!last?.isReturnStatement()) return 0
  const value = last.node.argument
  if (!value || t.isUnaryExpression(value, { operator: 'void' })) return 0
  if (inert(last.get('argument'))) last.remove()
  else last.replaceWith(t.expressionStatement(value))
  return 1
}

/**
 * One pass of the add-on rewrites over the program functions under `program`, whose helpers are
 * `prelude` (`{ top, helpers }`). Returns how many rewrites were made.
 */
export function addonPass(program, prelude) {
  let made = 0
  program.scope.crawl()
  program.traverse({
    Function(fn) {
      made += mergePushes(fn, prelude)
      made += constructs(fn, prelude)
      made += methodCalls(fn, prelude)
      made += unreadReturn(fn)
    },
  })
  program.scope.crawl()
  program.traverse({
    Function(fn) {
      made += deadWrites(fn)
    },
  })
  return made
}
