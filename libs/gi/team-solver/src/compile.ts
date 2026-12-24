import type { OptNode } from '@genshin-optimizer/gi/wr'

/** A function that computes folded targets from their inputs. */
export function compileTargets(
  targets: readonly OptNode[],
  keyIndex: ReadonlyMap<string, number>
): (inputs: Float64Array) => number[] {
  const names = new Map<OptNode, string>()
  let body = ''
  function visit(node: OptNode): string {
    let name = names.get(node)
    if (name) return name
    if (node.operation === 'const') name = `(${node.value})`
    else {
      name = `x${names.size}`
      // the operands come first, and take names after this one
      names.set(node, name)
      const code = expression(node)
      body += `const ${name}=${code};\n`
    }
    names.set(node, name)
    return name
  }
  function expression(node: Exclude<OptNode, { operation: 'const' }>): string {
    if (node.operation === 'read') {
      const index = keyIndex.get(node.path[1])
      if (node.path[0] !== 'dyn' || index === undefined)
        throw new Error(`Unknown input ${node.path.join('.')}`)
      return `v[${index}]`
    }
    const operands = (node.operands as OptNode[]).map(visit)
    const [a, b, c, d] = operands
    switch (node.operation) {
      case 'add':
        return operands.join('+')
      case 'mul':
        return operands.join('*')
      case 'min':
      case 'max':
        return `Math.${node.operation}(${operands.join()})`
      case 'threshold':
        return `(${a}>=${b})?${c}:${d}`
      case 'res':
        return `res(${a})`
      case 'sum_frac':
        return `${a}/(${a}+${b})`
      default:
        throw new Error('Unsupported operation')
    }
  }
  const outputs = targets.map(visit)
  return new Function(
    `function res(r){if(r<0)return 1-r/2;else if(r>=0.75)return 1/(r*4+1);return 1-r}
return function(v){
${body}return [${outputs.join()}]
}`
  )() as (inputs: Float64Array) => number[]
}
