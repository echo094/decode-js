import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { decline, requireValue } from '../refusal/refusal.js'

// The parts of one encoded program, found by what the interpreter cannot run without: a function
// that fetches the next number of its code and dispatches on it, and the call that starts it on the
// entry function's code. No name is read, so a renamed file gives the same parts.

const CODE = 'not-cy-jsvmp'

// `code[position++]`, both of them parameters of the function: their parameter indexes, or null.
function fetchOf(node, fn) {
  if (!t.isMemberExpression(node, { computed: true })) return null
  const { object, property } = node
  if (!t.isUpdateExpression(property, { operator: '++', prefix: false }))
    return null
  const parameter = (id) =>
    t.isIdentifier(id)
      ? fn.node.params.findIndex((p) => t.isIdentifier(p, { name: id.name }))
      : -1
  const code = parameter(object)
  const position = parameter(property.argument)
  return code < 0 || position < 0 ? null : { code, position }
}

// The one value a variable is given, by its declaration or by a single assignment.
function onlyValue(binding) {
  if (!binding) return null
  const init = binding.path.isVariableDeclarator() && binding.path.node.init
  const writes = binding.constantViolations.filter((path) => path.node.right)
  if (init) return writes.length === 0 ? init : null
  return writes.length === 1 ? writes[0].node.right : null
}

// A `switch` in a loop of its function whose discriminant is the fetch, directly or by a variable.
function dispatchAt(path) {
  const fn = path.getFunctionParent()
  if (!fn?.isFunctionDeclaration()) return null
  const loop = path.findParent((p) => p.isLoop() || p === fn)
  if (loop === fn) return null
  const { discriminant } = path.node
  // The `switch` has a scope of its own, where a handler may declare the same name.
  const { scope } = path.parentPath
  const fetched = t.isIdentifier(discriminant)
    ? onlyValue(scope.getBinding(discriminant.name))
    : discriminant
  const fetch = fetchOf(fetched, fn)
  return fetch && { fn, dispatch: path, fetch }
}

const isInside = (path, ancestor) =>
  Boolean(path.findParent((p) => p === ancestor))

// The literal a constant variable outside the interpreter is declared with.
function declaredLiteral(id, scope, type) {
  const binding = t.isIdentifier(id) && scope.getBinding(id.name)
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return null
  const { init } = binding.path.node
  return t.is(type, init) ? init : null
}

// `table.entry.code` or its computed spelling: the table's name and the two keys.
function tableRead(node) {
  const key = (member) => {
    if (!t.isMemberExpression(member)) return null
    if (!member.computed) return member.property.name
    return t.isStringLiteral(member.property) ? member.property.value : null
  }
  const codeKey = key(node)
  const entry = codeKey && key(node.object)
  return entry ? { table: node.object.object, entry, codeKey } : null
}

// The call outside the interpreter that starts it: a scope, an empty stack, position 0 and the
// entry function's code, each at the index of the parameter it fills.
function readBoot({ fn, fetch }) {
  const { name } = fn.node.id
  const calls = fn.parentPath.scope
    .getBinding(name)
    .referencePaths.filter((path) => !isInside(path, fn))
  if (calls.length !== 1 || calls[0].key !== 'callee')
    decline(CODE, 'The interpreter is not started by one call')
  const boot = calls[0].parentPath
  const args = boot.node.arguments
  const stack = args.findIndex(
    (node) => t.isArrayExpression(node) && node.elements.length === 0,
  )
  const scope = [0, 1, 2, 3].find(
    (k) => ![stack, fetch.code, fetch.position].includes(k),
  )
  const read = tableRead(args[fetch.code])
  if (
    args.length !== 4 ||
    stack < 0 ||
    !read ||
    !t.isIdentifier(args[scope]) ||
    !t.isNumericLiteral(args[fetch.position], { value: 0 })
  )
    decline(CODE, 'The starting call has another shape')
  const functions = requireValue(
    declaredLiteral(read.table, boot.scope, 'ObjectExpression'),
    'unread-container',
    'The function table is not a constant object literal',
  )
  const { entry, codeKey } = read
  const shared = findShared({ fn, fetch }, read.table.name)
  const parameters = { ...fetch, stack, scope }
  return { functions, entry, codeKey, shared, parameters }
}

// The constant pool: the one constant array literal outside the interpreter that the interpreter
// uses only by reading its elements.
function findPool(fn) {
  const outer = Object.values(fn.parentPath.scope.getAllBindings())
  const pools = outer.filter((binding) => {
    if (!binding.constant || !binding.path.isVariableDeclarator()) return false
    if (!t.isArrayExpression(binding.path.node.init)) return false
    const uses = binding.referencePaths
    return (
      uses.length > 0 &&
      uses.every(
        (path) =>
          isInside(path, fn) &&
          path.key === 'object' &&
          path.parent.computed &&
          path.parentPath.key !== 'left',
      )
    )
  })
  if (pools.length !== 1)
    decline('unread-container', 'The constant pool is not one array literal')
  return pools[0].path.node.init
}

// The array functions without code of their own run in, and the key of their table entries that holds
// where each starts: the interpreter goes on in that array, at the place it copied from the entry. Null
// where the interpreter has no such thing.
function findShared({ fn, fetch }, table) {
  const code = fn.node.params[fetch.code].name
  let literal = null
  let startKey = null
  fn.traverse({
    AssignmentExpression({ node, scope }) {
      if (t.isIdentifier(node.left, { name: code }))
        literal =
          literal ?? declaredLiteral(node.right, scope, 'ArrayExpression')
    },
    ObjectProperty({ node: { value } }) {
      const read =
        t.isMemberExpression(value, { computed: false }) &&
        t.isMemberExpression(value.object, { computed: true }) &&
        t.isIdentifier(value.object.object, { name: table })
      if (read) startKey = startKey ?? value.property.name
    },
  })
  return literal && startKey ? { code: literal, startKey } : null
}

/**
 * The interpreter of an encoded program and the literals it runs. The file must be that program
 * alone: one statement, since anything beside it would be lost.
 */
export function findInterpreter(ast) {
  const found = []
  traverse(ast, {
    SwitchStatement(path) {
      const dispatch = dispatchAt(path)
      if (dispatch) found.push(dispatch)
    },
  })
  if (found.length !== 1)
    decline(CODE, `Expected one interpreter, found ${found.length}`)
  if (ast.program.body.length !== 1)
    decline(CODE, 'The file holds code beside the encoded program')
  const [{ fn, dispatch }] = found
  return { fn, dispatch, pool: findPool(fn), ...readBoot(found[0]) }
}
