import traverse from '@babel/traverse'

/** The Babel path of `ast`'s program, for the stages that read scopes. */
export function programPath(ast) {
  let program = null
  traverse(ast, {
    Program(path) {
      program = path
      path.stop()
    },
  })
  return program
}
