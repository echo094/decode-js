import * as t from '@babel/types'

// Whether a place in the tree is written: the one answer for a name's occurrence and for a member.
// A place is `{ parent, key, outer }`, `parent[key]` (or an element of it) the node and `outer` the
// parent's own place, as `hostOccurrences` gives it.

// The key each node type writes its operand at. A default's own value (`[x = 1]`) is read.
const WRITTEN_KEYS = Object.freeze({
  AssignmentExpression: 'left',
  AssignmentPattern: 'left',
  UpdateExpression: 'argument',
  ForInStatement: 'left',
  ForOfStatement: 'left',
  ArrayPattern: 'elements',
  RestElement: 'argument',
  FunctionDeclaration: 'id',
  ClassDeclaration: 'id',
})

// Whether the declarator at the place `outer` is the head of a `for-in` or `for-of`, which writes
// it on every pass.
const isLoopHead = (outer) =>
  t.isForXStatement(outer?.outer?.parent) && outer.outer.key === 'left'

/**
 * Whether the node at a place is written there: assigned, updated, bound by a pattern, set by a
 * `for-in` or `for-of` head, or declared with a value (a function's and a class's name among them).
 */
export function isWrite({ parent, key, outer }) {
  if (t.isVariableDeclarator(parent))
    return key === 'id' && (!!parent.init || isLoopHead(outer))
  // `{ a: x }` binds `x` in a pattern and reads it in an object.
  if (t.isObjectProperty(parent))
    return key === 'value' && t.isObjectPattern(outer?.parent)
  return (
    Object.hasOwn(WRITTEN_KEYS, parent?.type) &&
    WRITTEN_KEYS[parent.type] === key
  )
}

/** Whether the name at a place is only declared there, neither read nor written: `var x;`. */
export const isDeclaration = (place) =>
  t.isVariableDeclarator(place.parent) && place.key === 'id' && !isWrite(place)

const placeOf = (path) =>
  path && {
    parent: path.parent,
    key: path.listKey ?? path.key,
    outer: placeOf(path.parentPath),
  }

/** Whether the node at the Babel path `path` is written there (`isWrite`). */
export const isWrittenPath = (path) => isWrite(placeOf(path))
