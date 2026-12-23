import * as t from '@babel/types'

// What the emitted slot program came from: its variables marked with their registers, its functions
// paired with the frames' input functions and named as they were.

/**
 * Marks, under `root`, each declarator the backend wrote (`variables`, its record of each variable's
 * function, register and web): its identifier carries
 * `extra.fymoduleRegister = { frame, register, web }`, and a slot's also `extra.fymoduleSlot`, the
 * same record. A slot is a register of a frame's slot arrays, below the frame's record count and no
 * try's catch register; the registers above are the stage's temporaries and catch registers. Each
 * catch parameter this run of the backend wrote (its `vmCatch` mark naming `run`, the run's token;
 * a copy of an island program's keeps that program's) carries `extra.fymoduleCatch = { frame }`.
 * Returns `{ slots, temporaries }`, the backend's variables of each kind.
 */
export function markVariables(root, variables, record, run) {
  const catches = new Set(
    [...record.catches.values()].map(
      ({ frame, register }) => `${frame}:${register}`,
    ),
  )
  const isSlot = ({ functionId, register }) =>
    register < record.frames[functionId].registerCount &&
    !catches.has(`${functionId}:${register}`)
  const census = { slots: 0, temporaries: 0 }
  for (const variable of variables.values())
    census[isSlot(variable) ? 'slots' : 'temporaries']++
  t.traverseFast(root, (node) => {
    const caught = t.isCatchClause(node) ? node.param?.extra?.vmCatch : null
    if (caught?.run === run)
      node.param.extra = {
        ...node.param.extra,
        fymoduleCatch: { frame: caught.functionId },
      }
    if (!t.isVariableDeclarator(node) || !t.isIdentifier(node.id)) return
    const variable = variables.get(node.id.name)
    if (!variable) return
    const mark = {
      frame: variable.functionId,
      register: variable.register,
      web: variable.web,
    }
    node.id.extra = {
      ...node.id.extra,
      fymoduleRegister: mark,
      ...(isSlot(variable) ? { fymoduleSlot: mark } : {}),
    }
  })
  return census
}

/**
 * The functions under `root` the backend wrote for a frame, each named by the driver's mark
 * (`extra.vmFunction`, the frame's id), with the input function the frame lowered:
 * `[{ input, written }]`.
 */
export function frameFunctions(root, record) {
  const pairs = []
  t.traverseFast(root, (node) => {
    const mark = t.isFunction(node) ? node.extra?.vmFunction : null
    if (mark && node !== root)
      pairs.push({
        input: record.frames[mark.functionId].node,
        written: node,
      })
  })
  return pairs
}

/**
 * Gives each written function its input's own name where the input is a named function
 * expression: inside it the name always reads the function itself, and outside the program reads
 * it as the function's `name`. A declaration's name is a binding later code may write, written
 * back by `writeHostDeclarations`. Returns how many were named.
 */
export function nameFrameFunctions(functions) {
  let named = 0
  for (const { input, written } of functions)
    if (
      t.isFunctionExpression(input) &&
      input.id &&
      t.isFunctionExpression(written) &&
      !written.id
    ) {
      written.id = t.identifier(input.id.name)
      named++
    }
  return named
}
