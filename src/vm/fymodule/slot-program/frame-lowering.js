import * as t from '@babel/types'
import { declines } from '../../decline.js'
import { ownDeclarations } from '../syntax/walks.js'
import { ExpressionLowering } from './expressions.js'
import { StatementLowering } from './statements.js'

// One frame of the slot program as a function of the program model: its head (the `var`s its own
// code declares), its hoisted functions, its statements, its end.

const { decline } = declines('fymodule-frontend')

// Each `var` name a function's own code declares (nested functions apart), in order.
const ownVarNames = (fn) => [
  ...new Set(
    ownDeclarations(fn.body)
      .filter(({ kind }) => kind === 'var')
      .flatMap((node) => Object.keys(t.getBindingIdentifiers(node))),
  ),
]

// Refuses a parameter that is no identifier, the last one's rest apart.
function checkParameters(params) {
  params.forEach((param, index) => {
    const rest =
      t.isRestElement(param) &&
      t.isIdentifier(param.argument) &&
      index === params.length - 1
    if (!t.isIdentifier(param) && !rest)
      decline('slot-program-parameter', `A parameter written ${param.type}`)
  })
}

/** One frame's function: its head, its statements, its end. */
export class FrameLowering {
  constructor(program, frame) {
    this.program = program
    this.frame = frame
    this.cases = program.cases
    this.values = new ExpressionLowering(program, frame)
    this.statements = new StatementLowering(program, frame, this.values)
  }

  lower() {
    const { params, body } = this.frame.node
    checkParameters(params)
    const cases = this.cases.begin()
    this.cases.place(this.program.entryLabel(this.frame))
    const hoisted = body.body.filter((item) => t.isFunctionDeclaration(item))
    this.head(hoisted.filter((item) => this.program.isFrame(item)))
    for (const declaration of hoisted) this.hoistedFunction(declaration)
    this.statements.list(body.body.filter((item) => !hoisted.includes(item)))
    // The end of the body returns undefined.
    const value = this.values.into(
      t.unaryExpression('void', t.numericLiteral(0)),
    )
    this.cases.emit({ kind: 'return', source: value })
    return {
      cases,
      registerCount: this.values.maxRegister,
      params: params.map((param) => (param.argument ?? param).name),
      hasRest: t.isRestElement(params.at(-1)),
    }
  }

  // Declares the names of the frame's own `var`s, its slot arrays apart, and of `closures`, the
  // frames' functions its body declares.
  head(closures) {
    const { node, arrays } = this.frame
    const slotArrays = new Set(arrays.map(({ name }) => name))
    const hoisted = closures.map((item) => item.id.name)
    const names = new Set([
      ...ownVarNames(node).filter((name) => !slotArrays.has(name)),
      ...hoisted,
    ])
    if (!names.size) return
    const declaration = t.variableDeclaration(
      'var',
      [...names].map((name) => t.variableDeclarator(t.identifier(name))),
    )
    // The head and the frame's hoisted closures, for `writeHostDeclarations` to find in the
    // emitted function (the backend writes a js-block's statements as clones, `extra` kept).
    declaration.extra = { fymoduleHead: { hoisted } }
    this.cases.emit({ kind: 'js-block', statements: [declaration] })
  }

  // A function declaration of the body's top level: a frame's is a closure written to its name,
  // declared by the head; any other names no register and stays as written.
  hoistedFunction(declaration) {
    if (!this.program.isFrame(declaration)) {
      const statements = [t.cloneNode(declaration, true)]
      this.cases.emit({ kind: 'js-block', statements })
      return
    }
    const mark = this.values.mark()
    const source = this.values.temporary()
    this.values.closure(declaration, source)
    this.cases.emit({ kind: 'host-write', name: declaration.id.name, source })
    this.values.release(mark)
  }
}
