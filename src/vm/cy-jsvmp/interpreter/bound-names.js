import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'

// Stack calls through names. The interpreter holds an array of numbers, and a function without
// parameters that replaces each number by a method of the stack; every call has a variable of its own
// that starts as one element.

const refuse = (message) => decline('unknown-operation', message)

const elementOf = (node, array) =>
  t.isMemberExpression(node, { computed: true }) &&
  t.isIdentifier(node.object, array ? { name: array } : undefined)

// The one method of the stack a statement names.
function methodIn(statement, stack) {
  const names = new Set()
  t.traverseFast(statement, (node) => {
    if (
      t.isMemberExpression(node, { computed: false }) &&
      t.isIdentifier(node.object, { name: stack })
    )
      names.add(node.property.name)
  })
  if (names.size !== 1) refuse('A number stands for no one stack method')
  return [...names][0]
}

const only = (node) =>
  t.isBlockStatement(node)
    ? only(node.body.filter((n) => !t.isEmptyStatement(n))[0])
    : node

// `if (array[i] == n) array[i] = <method>; else ...`: the array, the method of each number and that
// of every other.
function readChain(node, stack) {
  const methods = new Map()
  let array
  let at = node
  for (; t.isIfStatement(at); at = only(at.alternate)) {
    const { left, operator, right } = at.test
    if (
      operator !== '==' ||
      !elementOf(left, array) ||
      !t.isNumericLiteral(right)
    )
      refuse('The stack methods are chosen by another test')
    array = left.object.name
    methods.set(right.value, methodIn(at.consequent, stack))
  }
  return { array, methods, other: methodIn(at, stack) }
}

// The loop that fills the array: in a function of its own, or where a minifier put the loop or the function
// in place of the call.
function fillingLoop(node) {
  const fn = node.expression?.callee ?? node
  const isFunction = t.isFunction(fn) && fn.params.length === 0
  const loop = isFunction ? only(fn.body) : node
  return t.isForStatement(loop) && t.isIfStatement(only(loop.body))
    ? loop
    : null
}

const isCallOf = (node, name) =>
  t.isExpressionStatement(node) &&
  t.isCallExpression(node.expression) &&
  t.isIdentifier(node.expression.callee, { name })

// Renames each variable that hides the stack's name `stack` of `fn` where the path stands.
function uncoverStack(path, fn, stack) {
  let { scope } = path.scope.getBinding(stack)
  for (; scope !== fn.scope; { scope } = path.scope.getBinding(stack))
    scope.rename(stack)
}

/**
 * Makes every call through such a name a call of the stack's method, and takes the names, the array
 * and its function out of the interpreter `fn`.
 */
export function restoreMethodCalls(fn, stack) {
  const { body } = fn.node.body
  const fillers = body.filter(fillingLoop)
  if (fillers.length !== 1) refuse('The stack methods are bound another way')
  const [filler] = fillers
  const { array, methods, other } = readChain(
    only(fillingLoop(filler).body),
    stack,
  )
  const numbers = fn.scope.getBinding(array)?.path.node.init
  if (!t.isArrayExpression(numbers)) refuse('The stack methods have no numbers')
  for (const { path, referencePaths } of Object.values(fn.scope.bindings)) {
    const { id, init } = path.node
    if (!path.isVariableDeclarator() || !elementOf(init, array)) continue
    const number = numbers.elements[init.property.value]?.value
    if (number === undefined) refuse(`${id.name} stands for no stack method`)
    const method = methods.get(number) ?? other
    for (const reference of referencePaths) {
      const { key, parent } = reference
      if (key !== 'callee') refuse(`${id.name} is used other than by a call`)
      uncoverStack(reference, fn, stack)
      parent.callee = t.memberExpression(
        t.identifier(stack),
        t.identifier(method),
      )
    }
  }
  const isBinding = ({ init }) => init === numbers || elementOf(init, array)
  fn.node.body.body = body.filter((node) => {
    if (node === filler || (filler.id && isCallOf(node, filler.id.name)))
      return false
    if (!t.isVariableDeclaration(node)) return true
    node.declarations = node.declarations.filter((one) => !isBinding(one))
    return node.declarations.length > 0
  })
}
