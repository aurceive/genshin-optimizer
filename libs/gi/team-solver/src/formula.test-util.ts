import type { OptNode } from '@genshin-optimizer/gi/wr'

/** The value of a folded formula at one point. */
export function evaluate(node: OptNode, input: Record<string, number>): number {
  const ops = (node.operands as OptNode[]).map((n) => evaluate(n, input))
  switch (node.operation) {
    case 'const':
      return node.value
    case 'read':
      return input[node.path[1]]
    case 'add':
      return ops.reduce((a, b) => a + b, 0)
    case 'mul':
      return ops.reduce((a, b) => a * b, 1)
    case 'min':
      return Math.min(...ops)
    case 'max':
      return Math.max(...ops)
    case 'threshold':
      return ops[0] >= ops[1] ? ops[2] : ops[3]
    case 'res': {
      const r = ops[0]
      return r < 0 ? 1 - r / 2 : r >= 0.75 ? 1 / (r * 4 + 1) : 1 - r
    }
    case 'sum_frac':
      return ops[0] / (ops[0] + ops[1])
    default:
      throw new Error('unsupported')
  }
}

/** Deterministic pseudo-random numbers for reproducible cases. */
export function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}
