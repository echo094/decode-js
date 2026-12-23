import * as t from '@babel/types'
import { evaluateConstant } from './constant-value.js'
import { decline, decodeState } from './dispatcher.js'
import { declaresLexically, hostOccurrences } from '../host-names/host-names.js'
import { isDeclaration, isWrite } from '../host-names/writes.js'
import { KEEPS_LEFT } from '../syntax/operators.js'
import { nodesUnder } from '../syntax/walks.js'

// One state of a flattened loop as the statements it runs: the case the dispatcher enters and the
// cases it falls through to, with each header variable replaced by its value in that state and
// every test those values decide folded to the branch it takes. Tests the header does not decide
// stay as written.

// A statement's body as a list: a block's own statements, when they declare nothing lexical.
function asList(node) {
  if (!node) return []
  const open = t.isBlockStatement(node) && !declaresLexically(node.body)
  return open ? node.body : [node]
}

const isPureLiteral = (node) =>
  t.isNumericLiteral(node) ||
  t.isStringLiteral(node) ||
  t.isBooleanLiteral(node) ||
  t.isNullLiteral(node)

const asStatement = (list) =>
  list.length === 1 ? list[0] : t.blockStatement(list)

// A callee (a call's, a tag's) that was a sequence and folds to a member stays `(0, X)`: `X(…)`
// would pass X's object as `this` where the sequence's call passed none.
function calledThrough(parent, key, before, folded) {
  const called =
    ((t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) &&
      key === 'callee') ||
    (t.isTaggedTemplateExpression(parent) && key === 'tag')
  return called &&
    t.isSequenceExpression(before) &&
    (t.isMemberExpression(folded) || t.isOptionalMemberExpression(folded))
    ? t.sequenceExpression([t.numericLiteral(0), folded])
    : folded
}

class StateFolding {
  constructor(constants) {
    // The literals that stand for a header variable: only a test that reads one is folded.
    this.constants = constants
  }

  // The constant a header-decided test evaluates to, as `{ value }`, or null.
  decided(test) {
    return nodesUnder(test).some((node) => this.constants.has(node))
      ? evaluateConstant(test)
      : null
  }

  statements(list) {
    return list.flatMap((statement) => this.statement(statement))
  }

  statement(node) {
    if (t.isIfStatement(node)) {
      node.test = this.expression(node.test)
      const test = this.decided(node.test)
      if (test)
        return this.statements(
          asList(test.value ? node.consequent : node.alternate),
        )
      node.consequent = asStatement(this.statements([node.consequent]))
      if (node.alternate)
        node.alternate = asStatement(this.statements([node.alternate]))
      return [node]
    }
    if (t.isExpressionStatement(node)) {
      node.expression = this.expression(node.expression)
      return isPureLiteral(node.expression) ? [] : [node]
    }
    if (t.isBlockStatement(node)) {
      node.body = this.statements(node.body)
      return [node]
    }
    this.children(node)
    return [node]
  }

  expression(node) {
    if (t.isFunction(node)) return node
    this.children(node)
    if (t.isConditionalExpression(node)) {
      const test = this.decided(node.test)
      if (test) return test.value ? node.consequent : node.alternate
    }
    if (t.isLogicalExpression(node)) {
      const left = this.decided(node.left)
      if (left)
        return KEEPS_LEFT[node.operator](left.value) ? node.left : node.right
    }
    if (t.isSequenceExpression(node)) {
      const kept = node.expressions.filter(
        (item, index) =>
          index === node.expressions.length - 1 || !isPureLiteral(item),
      )
      if (kept.length === 1) return kept[0]
      node.expressions = kept
    }
    return node
  }

  child(item) {
    if (!item || t.isFunction(item)) return item
    if (t.isExpression(item)) return this.expression(item)
    this.children(item)
    return item
  }

  // Folds every child of a node that is neither an if, an expression statement nor a block.
  children(node) {
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = node[key]
      if (Array.isArray(value)) {
        if (value.length && t.isStatement(value[0]))
          node[key] = this.statements(value)
        else node[key] = value.map((item) => this.child(item))
      } else if (value && t.isStatement(value) && !t.isFunction(value))
        node[key] = asStatement(this.statements([value]))
      else if (value && t.isExpression(value))
        node[key] = calledThrough(node, key, value, this.expression(value))
      else if (value && typeof value.type === 'string' && !t.isFunction(value))
        this.children(value)
    }
  }
}

// Replaces each header variable read in `root` by its value; returns the literals placed.
function placeHeader(root, header) {
  const constants = new Set()
  for (const found of hostOccurrences(root, new Set(header.keys()))) {
    const name = found.node.name
    if (found.inFunction)
      decline(
        'header-captured',
        `Header ${name} is read inside a nested function`,
      )
    if (isWrite(found) || isDeclaration(found))
      decline('header-written', `Header ${name} is written in a case`)
    const literal = t.valueToNode(header.get(name))
    constants.add(literal)
    t.traverseFast(literal, (node) => constants.add(node))
    if (found.index === null) found.parent[found.key] = literal
    else found.parent[found.key][found.index] = literal
  }
  return constants
}

/** The statements state `value` runs, specialized; an empty list when it enters no case. */
export function specializeState(dispatcher, value) {
  const { header, caseIndex } = decodeState(dispatcher, value)
  if (caseIndex < 0) return []
  const statements = dispatcher.dispatch.cases
    .slice(caseIndex)
    .flatMap((switchCase) => switchCase.consequent)
    .map((statement) => t.cloneNode(statement, true))
  const root = t.blockStatement(statements)
  const constants = placeHeader(root, header)
  return new StateFolding(constants).statements(root.body)
}
