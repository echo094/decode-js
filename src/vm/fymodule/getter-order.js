import * as t from '@babel/types'
import { CallForms } from './call-forms.js'
import { evaluatedBefore } from './fold-order.js'
import { nodesUnder } from './syntax/walks.js'

// The order proof of the string tables' folds: no read of a table runs before the table's write.
// Before it, the table is `undefined`, and its read throws. The outer function runs its statements
// once, in order; before a table's write, only those before it run, and what they call. A function
// that reads a table, or reaches a name or function that can, is hot; a name written a value that
// mentions a hot name or holds a hot function is hot too. The statements before the write may
// mention a hot name or function only where it runs nothing: a definition (a declared function, a
// function or value written to a name), a write of the name, a write of an element of an array the
// caller names writable by a literal index, or a bind through the captured `call` and `bind`
// (`bind` runs none of the function) written to a name or discarded (a store the backend left as
// its value, its register unread). A hot function then runs before
// the write only if code running before it named it otherwise, and none does: the function code
// that runs mentions no hot name (else it is hot), and environment code is handed none.

// Every identifier path under `root` that names a binding (read, written or declared), with it.
function namedBindings(root, out) {
  root.traverse({
    Identifier(path) {
      if (!path.isReferencedIdentifier() && !path.isBindingIdentifier()) return
      const binding = path.scope.getBinding(path.node.name)
      if (binding) out(path, binding)
    },
  })
}

// The flows of values into names under `fn`: `{ target, value }`, the binding written and the path
// of the value (a declarator's initializer, an assignment's right side, a declared function).
function flowsOf(fn) {
  const flows = []
  const add = (path, value) => {
    const binding = path.scope.getBinding(path.node.name)
    if (binding && value?.node) flows.push({ target: binding, value })
  }
  fn.traverse({
    VariableDeclarator(path) {
      if (path.get('id').isIdentifier()) add(path.get('id'), path.get('init'))
    },
    AssignmentExpression(path) {
      if (path.node.operator === '=' && path.get('left').isIdentifier())
        add(path.get('left'), path.get('right'))
    },
    FunctionDeclaration(path) {
      if (path.node.id) add(path.get('id'), path)
    },
  })
  return flows
}

class Heat {
  // `writable`: bindings of arrays the outer function made, whose element writes run nothing.
  constructor(fn, tables, writable = new Set()) {
    this.fn = fn
    this.writable = writable
    this.hot = new Set(tables)
    this.functions = new Map()
    namedBindings(fn, (path, binding) => {
      for (let at = path.getFunctionParent(); at && at !== fn; ) {
        if (!this.functions.has(at.node)) this.functions.set(at.node, new Set())
        this.functions.get(at.node).add(binding)
        at = at.parentPath.getFunctionParent()
      }
    })
    this.flows = flowsOf(fn)
    this.spread()
  }

  // Whether the function node `node` mentions a hot binding, itself or in a function it holds.
  hotFunction(node) {
    return [...(this.functions.get(node) ?? [])].some((b) => this.hot.has(b))
  }

  // Whether evaluating the value at `path` mentions a hot name or makes a hot function.
  hotValue(path) {
    if (path.isFunction()) return this.hotFunction(path.node)
    const hot = (at) => {
      const binding = at.scope.getBinding(at.node.name)
      return Boolean(binding && this.hot.has(binding))
    }
    if (path.isIdentifier()) return hot(path)
    let found = false
    path.traverse({
      Function: (at) => {
        if (this.hotFunction(at.node)) found = true
        at.skip()
      },
      Identifier: (at) => {
        if (hot(at)) found = true
      },
    })
    return found
  }

  spread() {
    for (let grown = true; grown; ) {
      grown = false
      for (const { target, value } of this.flows)
        if (!this.hot.has(target) && this.hotValue(value)) {
          this.hot.add(target)
          grown = true
        }
    }
  }
}

// Whether the mention at `path` of a hot name runs nothing: a write or declaration of it, a write
// of an element of a writable array by a literal index, or the function a bind through the
// captured `call` and `bind` binds, the bound function written to a name or discarded.
function inertMention(path, forms, heat) {
  const parent = path.parentPath
  if (parent.isAssignmentExpression({ operator: '=' }) && path.key === 'left')
    return true
  if (
    elementWrite(path) &&
    heat.writable.has(path.scope.getBinding(path.node.name))
  )
    return true
  if (parent.isVariableDeclarator() && path.key === 'id') return true
  if (parent.isFunctionDeclaration() && path.key === 'id') return true
  if (path.listKey !== 'arguments') return false
  const form = forms.formOf(path)
  return (
    form?.kind === 'bind' &&
    (writtenToName(form.call) || form.call.parentPath.isExpressionStatement())
  )
}

/** Whether the mention at `path` is the object of `name[N] = …`, `N` a number literal. */
export function elementWrite(path) {
  const member = path.parentPath
  return (
    member.isMemberExpression({ computed: true }) &&
    path.key === 'object' &&
    t.isNumericLiteral(member.node.property) &&
    member.parentPath.isAssignmentExpression({ operator: '=' }) &&
    member.key === 'left'
  )
}

// Whether the value at `path` is written whole to a name: a declarator's initializer or the right
// side of `name = …`.
function writtenToName(path) {
  const parent = path.parentPath
  return (
    (parent.isVariableDeclarator() && path.key === 'init') ||
    (parent.isAssignmentExpression({ operator: '=' }) &&
      path.key === 'right' &&
      parent.get('left').isIdentifier())
  )
}

// Whether the code at `path` (the outer function's own, its functions' bodies left out) mentions
// a hot name or makes a hot function only where it runs nothing; `inside` limits it to those nodes.
function quiet(path, heat, forms, inside) {
  let ok = true
  // A function made here runs nothing unless it is hot and stands where it could be called.
  const made = (at) =>
    !heat.hotFunction(at.node) ||
    at.isFunctionDeclaration() ||
    writtenToName(at)
  const mention = (at) => {
    if (!at.isReferencedIdentifier() && !at.isBindingIdentifier()) return
    const binding = at.scope.getBinding(at.node.name)
    if (binding && heat.hot.has(binding) && !inertMention(at, forms, heat))
      ok = false
  }
  if (path.isFunction()) return !inside && made(path)
  path.traverse({
    Function(at) {
      if ((!inside || inside.has(at.node)) && !made(at)) ok = false
      at.skip()
    },
    Identifier(at) {
      if (!inside || inside.has(at.node)) mention(at)
    },
  })
  return ok
}

/**
 * How many statements of the outer function `fn`'s body, from its start, run no read of the
 * bindings `hot` and call no function that can: the count, and the heat (`hot`, the bindings hot
 * by flow). `writable`: bindings of arrays whose element writes by a literal index run nothing.
 * `captures` are as `provedOrder`'s.
 */
export function quietPrefix(fn, hot, captures, writable) {
  const forms = new CallForms(captures)
  const heat = new Heat(fn, hot, writable)
  const body = fn.get('body.body')
  let clear = 0
  while (clear < body.length && quiet(body[clear], heat, forms)) clear++
  return { clear, hot: heat.hot }
}

/**
 * The tables of the outer function `fn` no read of which can run before their write: a Set of
 * the bindings of `tables` (each `{ binding, statement, write }`, the table's binding, the path of
 * the statement of `fn`'s body holding its one write, and the write's node: a declarator or an
 * assignment). `captures` are the built-in capture recovery's, naming the bound `call` and `bind`.
 */
export function provedOrder(fn, tables, captures) {
  const forms = new CallForms(captures)
  const heat = new Heat(
    fn,
    tables.map(({ binding }) => binding),
  )
  const body = fn.get('body.body')
  const proved = new Set()
  let clear = 0
  const ordered = [...tables].sort((a, b) => a.statement.key - b.statement.key)
  for (const table of ordered) {
    while (clear < table.statement.key && quiet(body[clear], heat, forms))
      clear++
    if (clear < table.statement.key) break
    if (writtenQuietly(table, heat, forms)) proved.add(table.binding)
  }
  return proved
}

// Whether what the write's own statement evaluates before the write is quiet.
function writtenQuietly({ statement, write }, heat, forms) {
  const node = statement.node
  let before
  if (t.isVariableDeclaration(node)) {
    const at = node.declarations.indexOf(write)
    before = at < 0 ? null : node.declarations.slice(0, at)
  } else if (t.isExpressionStatement(node))
    before = evaluatedBefore(node.expression, write)
  if (!before) return false
  return quiet(statement, heat, forms, new Set(before.flatMap(nodesUnder)))
}
