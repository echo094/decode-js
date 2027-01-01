import * as t from '@babel/types'
import _traverse from '@babel/traverse'
import { isArgumentsCopy } from './single-use.js'

const traverse = _traverse.default ?? _traverse

// The names of variables and globals used in `node`.
function namesIn(node, names = new Set()) {
  if (t.isIdentifier(node)) names.add(node.name)
  for (const key of t.VISITOR_KEYS[node.type]) {
    if (['property', 'key'].includes(key) && !node.computed) continue
    if (key === 'label') continue
    for (const child of [node[key]].flat()) if (child) namesIn(child, names)
  }
  return names
}

function free(role, taken) {
  let name = role
  for (let number = 2; taken.has(name); number++) name = `${role}${number}`
  taken.add(name)
  return name
}

function roleOf(binding) {
  if (binding.path.isCatchClause()) return 'error'
  return binding.constantViolations.some(({ node }) =>
    isArgumentsCopy(node.right),
  )
    ? 'args'
    : 'value'
}

// Each label of a function by what it labels, a loop or another statement.
function nameLabels(path, taken) {
  const { node } = path
  const old = node.label.name
  const name = free(t.isLoop(node.body) ? 'loop' : 'block', taken)
  t.traverseFast(node, (child) => {
    if (child.label?.name === old) child.label.name = name
  })
}

/**
 * Names what the bytecode has no name for by its role: `args` the arguments, `error` what a catch
 * takes, `value` another value of a variable in `unnamed`, and `loop` or `block` a label. A number
 * keeps a name apart from every other the scope or a function inside it uses, a global's included.
 * A catch in `named` has its variable's name.
 */
export function nameValues(tree, unnamed, named) {
  const labels = new Map()
  traverse.cache.clear()
  traverse(tree, {
    // Outermost first, so an inner scope sees the names it uses of the outer ones.
    Scopable({ node, scope }) {
      if (scope.block !== node) return
      const own = Object.values(scope.bindings).filter(
        ({ identifier, path }) =>
          path.isCatchClause()
            ? !named.has(path.node)
            : unnamed.has(identifier.name),
      )
      if (!own.length) return
      const taken = namesIn(node)
      for (const binding of own)
        scope.rename(binding.identifier.name, free(roleOf(binding), taken))
    },
    LabeledStatement(path) {
      const fn = path.getFunctionParent()?.node ?? null
      if (!labels.has(fn)) labels.set(fn, new Set())
      nameLabels(path, labels.get(fn))
    },
  })
}
