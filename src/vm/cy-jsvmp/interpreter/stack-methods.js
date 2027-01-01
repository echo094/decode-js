import * as t from '@babel/types'
import { decline } from '../refusal/refusal.js'
import { readStackClass } from './stack-class.js'

// Turns the stack of an interpreter, an object of a class of its own, into an array.

const refuse = (message) => decline('unknown-operation', message)

/**
 * The stack of the interpreter `fn`: its parameter's name, and the path of the class the start call
 * constructs for it.
 */
export function findStack(fn) {
  const { name } = fn.node.id
  const starts = fn.parentPath.scope
    .getBinding(name)
    .referencePaths.filter((path) => !path.findParent((p) => p === fn))
  const args = starts.length === 1 ? (starts[0].parent.arguments ?? []) : []
  const index = args.findIndex((node) => t.isNewExpression(node))
  const made = fn.parentPath.scope.getBinding(args[index]?.callee.name)
  if (!made?.path.isFunctionDeclaration())
    refuse('The interpreter is not started on a stack of its own')
  return { stack: fn.node.params[index].name, made }
}

// `a = stack.push(v)` gives a what is pushed, which an array's `push` does not.
function writePush(path, call) {
  const { parentPath: target } = path
  if (target.isExpressionStatement()) return
  const statement = target.parentPath
  if (
    !target.isAssignmentExpression({ operator: '=' }) ||
    !t.isIdentifier(target.node.left) ||
    !statement.isExpressionStatement()
  )
    refuse('What a push returns is used')
  const register = target.node.left
  const [value] = call.arguments
  call.arguments = [t.cloneNode(register)]
  statement.container[statement.key] = t.blockStatement([
    t.expressionStatement(t.assignmentExpression('=', register, value)),
    t.expressionStatement(call),
  ])
}

function writeUse(path, members) {
  const member = path.parentPath
  if (path.key !== 'object' || !member.isMemberExpression({ computed: false }))
    return
  const { property } = member.node
  const name = members.get(property.name)
  if (!name) refuse(`The stack's ${property.name} is no method of an array`)
  member.node.property = t.identifier(name)
  if (name === 'length') return
  const call = member.parentPath
  if (member.key !== 'callee' || !call.isCallExpression())
    refuse(`The stack's ${name} is not called`)
  const { node } = call
  if (name === 'push') writePush(call, node)
  // The class's method has no parameter, so a name given to it is not looked at.
  else if (node.arguments.every((argument) => t.isIdentifier(argument)))
    node.arguments = []
  else refuse(`The stack's ${name} is given a value`)
}

/** Writes the stacks of `fn` as arrays, and takes their class, whose binding is `made`, out. */
export function restoreStacks(fn, stack, made) {
  const { members } = readStackClass(made.path.node)
  const uses = [...fn.scope.getBinding(stack).referencePaths]
  for (const { key, parent, parentPath, scope } of made.referencePaths) {
    if (key !== 'callee' || !t.isNewExpression(parent))
      refuse('The stack class is used otherwise')
    if (parentPath.parentPath.isVariableDeclarator())
      uses.push(...scope.getBinding(parentPath.parent.id.name).referencePaths)
    parentPath.container[parentPath.key] = t.arrayExpression([])
  }
  for (const use of uses) writeUse(use, members)
  const { container, node } = made.path
  container.splice(container.indexOf(node), 1)
}
