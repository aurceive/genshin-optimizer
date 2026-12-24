import type { OptNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  dynRead,
  frac,
  max,
  min,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { evaluate, random } from './formula.test-util.js'
import { analyzeMonotonicity } from './monotonicity.js'
import { simplifyTargets } from './simplify.js'

const x = dynRead('x')
const y = dynRead('y')
const bounds = (key: string): [number, number] =>
  key === 'x' ? [1, 3] : [0, 2]
const analyze = (node: unknown) =>
  analyzeMonotonicity([node as OptNode], bounds)[0]
const simplify = (node: unknown) =>
  simplifyTargets([node as OptNode], bounds)[0]
const negative = (node: Parameters<typeof prod>[0]) => prod(-1, node)
/** `a / b`, as custom targets write it. */
const divide = (a: Parameters<typeof prod>[0], b: Parameters<typeof prod>[0]) =>
  prod(a, frac(1, sum(-1, b)))

describe('directions', () => {
  it('knows fractions with a negative part', () => {
    // x / (x - 0.5) falls towards 1
    expect(analyze(frac(x, -0.5))).toMatchObject({ interval: [1.2, 2] })
    expect(analyze(frac(x, -0.5)).signs.get('x')).toBe(-1)
    // the denominator may be negative throughout
    expect(analyze(frac(x, -4)).signs.get('x')).toBe(-1)
    // here it passes zero
    expect(analyze(frac(x, -2)).signs.get('x')).toBe(2)
    // and here it is zero at the end
    expect(analyze(frac(x, -1))).toMatchObject({
      interval: [1.5, Number.POSITIVE_INFINITY],
    })
    expect(analyze(frac(x, -1)).signs.get('x')).toBe(-1)
    // the numerator changes its sign, b does not
    expect(analyze(frac(sum(x, -2), 3)).signs.get('x')).toBe(1)
    expect(analyze(frac(2, x)).signs.get('x')).toBe(-1)
  })
  it('knows powers of what changes its sign', () => {
    const z = sum(x, -2)
    expect(analyze(prod(z, z, z))).toMatchObject({ interval: [-1, 1] })
    expect(analyze(prod(z, z, z)).signs.get('x')).toBe(1)
    expect(analyze(prod(z, z))).toMatchObject({ interval: [0, 1] })
    expect(analyze(prod(z, z)).signs.get('x')).toBe(2)
  })
  it('leaves out operands that never count', () => {
    const falls = negative(x)
    expect(analyze(min(x, sum(10, falls))).signs.get('x')).toBe(1)
    expect(analyze(max(x, falls)).signs.get('x')).toBe(1)
    expect(analyze(max(x, sum(3, falls))).signs.get('x')).toBe(2)
    expect(analyze(threshold(y, 3, falls, x)).signs.get('x')).toBe(1)
  })
})

describe('simplification', () => {
  it('removes what cancels out', () => {
    const z = prod(16, frac(x, 2000))
    expect(simplify(sum(2, y, z, negative(sum(1, z))))).toEqual(
      simplify(sum(1, y))
    )
    expect(simplify(sum(x, negative(x)))).toEqual(constant(0))
    // the denominator is the other factor
    expect(simplify(prod(5, sum(1, y, z), divide(x, sum(y, z, 1))))).toEqual(
      simplify(prod(5, x))
    )
    // also a multiple of it
    expect(simplify(prod(sum(2, prod(2, x)), divide(y, sum(1, x))))).toEqual(
      simplify(prod(2, y))
    )
  })
  it('takes together what is subtracted from its own multiple', () => {
    const z = min(1, prod(0.5, x))
    const node = sum(y, prod(3, x, y), prod(-3, y, x, z))
    expect(analyze(node).signs.get('y')).toBe(2)
    expect(analyze(simplify(node)).signs.get('y')).toBe(1)
  })
  it('divides a sum by its part', () => {
    // (y + 2 (1 + x)) / (1 + x) falls with x
    const node = prod(sum(y, prod(2, sum(1, x))), frac(1, x))
    expect(analyze(node).signs.get('x')).toBe(2)
    expect(analyze(simplify(node)).signs.get('x')).toBe(-1)
  })
  it('keeps a fraction whose denominator may be zero', () => {
    const node = prod(sum(x, -2), divide(y, sum(x, -2)))
    expect(evaluate(node as OptNode, { x: 2, y: 1 })).toBeNaN()
    expect(evaluate(simplify(node), { x: 2, y: 1 })).toBeNaN()
  })
  it('gives equal nodes as one object', () => {
    const [a, b] = simplifyTargets(
      [prod(2, sum(x, y)), prod(sum(y, x), 2)] as OptNode[],
      bounds
    )
    expect(a).toBe(b)
  })
})

it('keeps the values of random formulas, and their directions hold', () => {
  const next = random(11)
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]
  type Node = Parameters<typeof prod>[0]
  let known = 0
  let changed = 0
  for (let round = 0; round < 1500; round++) {
    const nodes: Node[] = [x, y, constant(1), constant(-1), constant(0.5)]
    for (let i = 0; i < 9; i++) {
      const [a, b, c] = [pick(nodes), pick(nodes), pick(nodes)]
      nodes.push(
        pick([
          () => sum(a, b, c),
          () => sum(a, negative(b)),
          () => prod(a, b),
          () => prod(a, a, b),
          () => sum(prod(a, b), prod(-2, b, c, a)),
          () => prod(sum(a, b), frac(1, sum(-1, b))),
          () => min(a, b),
          () => max(a, b),
          () => divide(a, b),
          () => frac(a, b),
          () => threshold(a, b, c, a),
        ])()
      )
    }
    const node = nodes.at(-1) as OptNode
    const simple = simplify(node)
    if (JSON.stringify(simple) !== JSON.stringify(node)) changed++
    const { signs, interval } = analyze(simple)
    for (let point = 0; point < 6; point++) {
      const at = { x: 1 + 2 * next(), y: 2 * next() }
      const value = evaluate(node, at)
      if (!Number.isFinite(value) || Math.abs(value) > 1e6) continue
      const slack = 1e-7 * Math.max(1, Math.abs(value))
      const same = evaluate(simple, at)
      expect(Math.abs(same - value)).toBeLessThan(slack)
      expect(same).toBeGreaterThan(interval[0] - slack)
      expect(same).toBeLessThan(interval[1] + slack)
      for (const key of ['x', 'y'] as const) {
        const sign = signs.get(key)
        if (sign === 2) continue
        const more = {
          ...at,
          [key]: at[key] + next() * (bounds(key)[1] - at[key]),
        }
        const change = evaluate(simple, more) - same
        if (sign === undefined) expect(Math.abs(change)).toBeLessThan(slack)
        else expect(change * sign).toBeGreaterThan(-slack)
        known++
      }
    }
  }
  expect(known).toBeGreaterThan(5000)
  expect(changed).toBeGreaterThan(300)
})
