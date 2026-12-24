import type { OptNode } from '@genshin-optimizer/gi/wr'
import { constant, prod, sum } from '@genshin-optimizer/gi/wr'
import { createAnalysis } from './monotonicity.js'

/** `base` plus every node times its coefficient. */
type Linear = { base: number; terms: Map<OptNode, number> }

/** Coefficients closer than this, relative to their parts, are equal. */
const EQUAL = 1e-12

/**
 * The same formulas without what cancels out or never matters while the inputs
 * stay within their bounds:
 * - `x + ... - x`, also inside of sums and multiples of sums;
 * - `x / x`, where the fraction is written as `a / (a + b)`, and `(x + y) / x`,
 *   which becomes `1 + y / x`;
 * - `x * y - x * z`, which becomes `x * (y - z)` if `y` or `z` is a number;
 * - operands of `min` and `max` that are never the least or the greatest, and
 *   the branch of a `threshold` that is never taken.
 *
 * Custom targets are full of these, since they build divisions and conditions
 * out of the few operations there are. Bounds and directions take each
 * occurrence of a stat for a separate number, so what cancels out looks to them
 * like a stat that both raises and lowers the target.
 *
 * Equal nodes of the result are the same object. The values are the same up to
 * rounding.
 */
export function simplifyTargets(
  roots: readonly OptNode[],
  bounds: (key: string) => [number, number]
): OptNode[] {
  const analyze = createAnalysis(bounds)
  const intervalOf = (node: OptNode) => analyze(node).interval

  const ids = new Map<OptNode, number>()
  const bySignature = new Map<string, OptNode>()
  /** The one node that stands for all equal to this; its operands are such. */
  function unique(node: OptNode): OptNode {
    if (ids.has(node)) return node
    const operands = (node.operands as OptNode[]).map(
      (operand) => ids.get(operand)!
    )
    // the order does not matter to these
    if (['add', 'mul', 'min', 'max'].includes(node.operation))
      operands.sort((a, b) => a - b)
    const signature = `${node.operation} ${
      node.operation === 'const'
        ? node.value
        : node.operation === 'read'
          ? node.path.join('.')
          : operands.join()
    }`
    const known = bySignature.get(signature)
    if (known) return known
    ids.set(node, ids.size)
    bySignature.set(signature, node)
    return node
  }
  const number = (value: number) => unique(constant(value) as OptNode)
  function combine(operation: 'add' | 'mul', operands: OptNode[]): OptNode {
    if (!operands.length) return number(operation === 'add' ? 0 : 1)
    if (operands.length === 1) return operands[0]
    return unique((operation === 'add' ? sum : prod)(...operands) as OptNode)
  }

  const linears = new Map<OptNode, Linear>()
  /** The node as a sum, with sums inside of it and their multiples opened. */
  function linearOf(node: OptNode): Linear {
    let result = linears.get(node)
    if (result) return result
    const operands = node.operands as OptNode[]
    if (node.operation === 'const')
      result = { base: node.value, terms: new Map() }
    else if (node.operation === 'add') result = total(operands).linear
    else if (node.operation === 'mul') {
      let factor = 1
      const rest: OptNode[] = []
      for (const operand of factorsOf(node))
        if (operand.operation === 'const') factor *= operand.value
        else rest.push(operand)
      const inner = combine('mul', rest)
      const { base, terms } =
        inner === node
          ? { base: 0, terms: new Map([[node, 1]]) }
          : linearOf(inner)
      result = {
        base: base * factor,
        terms: new Map([...terms].map(([term, x]) => [term, x * factor])),
      }
    } else result = { base: 0, terms: new Map([[node, 1]]) }
    linears.set(node, result)
    return result
  }
  /** The sum of nodes, and whether parts of it cancel out. */
  function total(nodes: readonly OptNode[]) {
    let base = 0
    let cancels = false
    const terms = new Map<OptNode, number>()
    const sizes = new Map<OptNode, number>()
    for (const linear of nodes.map(linearOf)) {
      base += linear.base
      for (const [term, x] of linear.terms) {
        const before = terms.get(term) ?? 0
        if (before * x < 0) cancels = true
        terms.set(term, before + x)
        sizes.set(term, (sizes.get(term) ?? 0) + Math.abs(x))
      }
    }
    for (const [term, x] of terms)
      if (Math.abs(x) <= EQUAL * sizes.get(term)!) terms.delete(term)
    return { linear: { base, terms }, cancels }
  }
  const nodeOf = ({ base, terms }: Linear) =>
    combine('add', [
      ...(base || !terms.size ? [number(base)] : []),
      ...[...terms].map(([term, x]) =>
        x === 1 ? term : combine('mul', [number(x), ...factorsOf(term)])
      ),
    ])
  const factorsOf = (node: OptNode): OptNode[] =>
    node.operation === 'mul'
      ? (node.operands as OptNode[]).flatMap(factorsOf)
      : [node]

  /** How many times `b` is in `a`, if it is a number. */
  function ratioOf(a: Linear, b: Linear): number | undefined {
    if (!a.terms.size || a.terms.size !== b.terms.size) return undefined
    const [[first, x]] = b.terms
    const ratio = (a.terms.get(first) ?? Number.NaN) / x
    const close = (x: number, y: number) =>
      Math.abs(x - y) <= EQUAL * Math.max(Math.abs(x), Math.abs(y))
    return close(a.base, ratio * b.base) &&
      [...b.terms].every(([term, x]) =>
        close(a.terms.get(term) ?? Number.NaN, ratio * x)
      )
      ? ratio
      : undefined
  }
  /** The product, with denominators cancelled against other factors. */
  function product(node: OptNode): OptNode {
    let factors = factorsOf(node)
    let changed = false
    for (;;) {
      const next = cancelOne(factors)
      if (!next) break
      factors = next
      changed = true
    }
    if (!changed) return node
    let scale = 1
    const rest: OptNode[] = []
    for (const factor of factors)
      if (factor.operation === 'const') scale *= factor.value
      else rest.push(factor)
    return combine('mul', [
      ...(scale === 1 && rest.length ? [] : [number(scale)]),
      ...rest,
    ])
  }
  function cancelOne(factors: OptNode[]): OptNode[] | undefined {
    for (const [i, fraction] of factors.entries()) {
      if (fraction.operation !== 'sum_frac') continue
      const [a, b] = fraction.operands
      const { linear } = total([a, b])
      const [lo, hi] = intervalOf(nodeOf(linear))
      if (!(lo > 0 || hi < 0)) continue
      for (const [j, factor] of factors.entries()) {
        if (j === i) continue
        const rest = factors.filter((_, k) => k !== i && k !== j)
        const ratio = ratioOf(linearOf(factor), linear)
        if (ratio !== undefined)
          return [...rest, ...factorsOf(a), number(ratio)]
        if (factor.operation !== 'add') continue
        const parts = factor.operands as readonly OptNode[]
        for (const [k, part] of parts.entries()) {
          const ratio = ratioOf(linearOf(part), linear)
          if (ratio === undefined) continue
          const others = combine(
            'add',
            parts.filter((_, l) => l !== k)
          )
          return [
            ...rest,
            combine('add', [
              combine('mul', [number(ratio), ...factorsOf(a)]),
              product(combine('mul', [...factorsOf(others), fraction])),
            ]),
          ]
        }
      }
    }
    return undefined
  }

  /** The sum, with one `x * y - x * z` taken together, if there is any. */
  function takeTogether(node: OptNode): OptNode | undefined {
    const operands = node.operands as readonly OptNode[]
    const parts = operands.map((operand) => {
      let scale = 1
      const factors: OptNode[] = []
      for (const factor of factorsOf(operand))
        if (factor.operation === 'const') scale *= factor.value
        else factors.push(factor)
      return { scale, factors }
    })
    // the pair with the most in common leaves the least to the rest
    let best: { i: number; j: number; left: OptNode[] } | undefined
    for (const [i, more] of parts.entries())
      for (const [j, less] of parts.entries()) {
        const size = less.factors.length
        if (size <= (best ? parts[best.j].factors.length : 0)) continue
        if (i === j || more.scale * less.scale >= 0) continue
        // all factors of the one are also in the other
        const left = [...more.factors]
        const within = less.factors.every((factor) => {
          const at = left.indexOf(factor)
          if (at < 0) return false
          left.splice(at, 1)
          return true
        })
        if (within && left.length) best = { i, j, left }
      }
    if (!best) return undefined
    const { i, j, left } = best
    const difference = combine('add', [
      number(parts[j].scale),
      combine('mul', [number(parts[i].scale), ...left]),
    ])
    return combine('add', [
      ...operands.filter((_, k) => k !== i && k !== j),
      combine('mul', [...parts[j].factors, visit(difference)]),
    ])
  }

  const done = new Map<OptNode, OptNode>()
  function visit(node: OptNode): OptNode {
    const cached = done.get(node)
    if (cached) return cached
    const operands = (node.operands as OptNode[]).map(visit)
    let result = unique(
      operands.every((operand, i) => operand === node.operands[i])
        ? node
        : ({ ...node, operands } as OptNode)
    )
    switch (result.operation) {
      case 'add': {
        const { linear, cancels } = total(result.operands)
        if (cancels) result = nodeOf(linear)
        while (result.operation === 'add') {
          const next = takeTogether(result)
          if (!next) break
          result = next
        }
        break
      }
      case 'mul':
        result = product(result)
        break
      case 'min':
      case 'max': {
        const { operation } = result
        const [lo, hi] = intervalOf(result)
        const open = (result.operands as OptNode[]).filter((operand) => {
          const [l, h] = intervalOf(operand)
          return operation === 'min' ? !(l > hi) : !(h < lo)
        })
        if (open.length === 1) result = open[0]
        else if (open.length < result.operands.length)
          result = unique({ ...result, operands: open } as OptNode)
        break
      }
      case 'threshold': {
        const [value, at, pass, fail] = result.operands as readonly OptNode[]
        const [lo, hi] = intervalOf(value)
        const [l, h] = intervalOf(at)
        if (lo >= h) result = pass
        else if (hi < l) result = fail
        break
      }
    }
    done.set(node, result)
    return result
  }
  return roots.map(visit)
}
