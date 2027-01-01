import { parse } from '@babel/parser'
import { generate } from '@babel/generator'
import traverse from '@babel/traverse'

export const parseScript = (source) => parse(source, { sourceType: 'script' })

// The encoded program with every variable renamed and the table's keys spelled otherwise, compact:
// what a minifier leaves, with nothing of the encoder's own names.
export function renamed(encoded) {
  const ast = parseScript(
    encoded.replaceAll('zhili', 'qa').replaceAll('variablePool', 'qb'),
  )
  let count = 0
  traverse(ast, {
    Scopable(path) {
      for (const name of Object.keys(path.scope.bindings))
        if (!name.startsWith('m$')) path.scope.rename(name, `m$${count++}`)
    },
  })
  return generate(ast, { compact: true }).code
}

// The jiamian edition's output with the encoder's own names replaced: by text, since each name has one
// meaning there and a scope-aware renaming of its thousands of variables takes minutes.
const NAMES =
  'constantPool changlc cshduei cltothis cbb_jsvmp getproto all duei start shuz argsList ogg op ' +
  'allthis cbbb args s_cbb zzhans banhhans g2 huuuu a1 a2 a3 a4 a5 a6 a7 a8 a9 offnew ' +
  'zhili variablePool cf cF Cf sf CFf gx num'

export function renamedJiamian(encoded) {
  const names = new Map(NAMES.split(' ').map((name, n) => [name, `n$${n}`]))
  return encoded.replace(/[\w$]+/g, (word) =>
    word.startsWith('cbb000000')
      ? `m$${word.slice(9)}`
      : (names.get(word) ?? word),
  )
}
