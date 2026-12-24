import type { OptNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  dynRead,
  frac,
  max,
  min,
  prod,
  res,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { compileAffineTargets, compileIntervalTargets } from './bounds.js'
import { evaluate, random } from './formula.test-util.js'

describe('interval bound of folded targets', () => {
  const keys = ['a', 'b', 'c']
  const keyIndex = new Map(keys.map((key, i) => [key, i]))
  const read = (key: string) => dynRead(key) as OptNode

  it('contains every point value of the box, including branches and fractions', () => {
    const next = random(7)
    function build(depth: number): OptNode {
      const pick = Math.floor(next() * (depth ? 9 : 2))
      const child = () => build(depth - 1)
      switch (pick) {
        case 0:
          return constant(Math.round((next() * 4 - 2) * 100) / 100) as OptNode
        case 1:
          return read(keys[Math.floor(next() * keys.length)])
        case 2:
          return sum(child(), child()) as OptNode
        case 3:
          return prod(child(), child(), child()) as OptNode
        case 4:
          return min(child(), child()) as OptNode
        case 5:
          return max(child(), child()) as OptNode
        case 6:
          return threshold(child(), child(), child(), child()) as OptNode
        case 7:
          return res(child()) as OptNode
        default:
          return frac(child(), child()) as OptNode
      }
    }
    const roots = Array.from({ length: 60 }, () => build(4))
    const intervals = compileIntervalTargets(roots, keyIndex)
    let checked = 0
    for (let box = 0; box < 40; box++) {
      const lo = Float64Array.from(keys, () => next() * 4 - 2)
      const hi = lo.map((value) => value + next() * 2)
      const out = intervals(lo, hi)
      for (let point = 0; point < 20; point++) {
        const input = Object.fromEntries(
          keys.map((key, i) => [key, lo[i] + next() * (hi[i] - lo[i])])
        )
        roots.forEach((root, r) => {
          const value = evaluate(root, input)
          const [low, high] = [out[2 * r], out[2 * r + 1]]
          if (!Number.isFinite(value) || Number.isNaN(low)) return
          const slack = 1e-9 * Math.max(1, Math.abs(value))
          expect(value).toBeGreaterThanOrEqual(low - slack)
          expect(value).toBeLessThanOrEqual(high + slack)
          checked++
        })
      }
    }
    expect(checked).toBeGreaterThan(20000)
  }, 60_000)

  it('gives affine upper bounds that hold at every point of the box', () => {
    const next = random(13)
    // 'a' and 'b' are linearized; 'c' plays a set count (branches may use it)
    function build(depth: number, linearOnly = false): OptNode {
      const pick = Math.floor(next() * (depth ? 9 : 2))
      const child = () => build(depth - 1, linearOnly)
      switch (pick) {
        case 0:
          return constant(Math.round((next() * 4 - 2) * 100) / 100) as OptNode
        case 1:
          return read(keys[Math.floor(next() * (linearOnly ? 2 : 3))])
        case 2:
          return sum(child(), child()) as OptNode
        case 3:
          return prod(child(), child(), child()) as OptNode
        case 4:
          return min(child(), child()) as OptNode
        case 5:
          return max(child(), child()) as OptNode
        case 6:
          return threshold(child(), child(), child(), child()) as OptNode
        case 7:
          return res(child()) as OptNode
        default:
          return frac(child(), child()) as OptNode
      }
    }
    const roots = Array.from({ length: 80 }, () => build(4))
    const affine = compileAffineTargets(roots, keyIndex, new Set([0, 1]), true)
    const n = keys.length
    let checked = 0
    let usable = 0
    let logs = 0
    for (let box = 0; box < 40; box++) {
      const lo = Float64Array.from(keys, () => next() * 4 - 2)
      const hi = lo.map((value) => value + next() * 2)
      // tangent to the logarithm at the centre or at any other point
      const out = affine(
        lo,
        hi,
        box % 2 ? lo.map((x, k) => x + next() * (hi[k] - x)) : undefined
      )
      roots.forEach((root, r) => {
        const [K, ...w] = out.subarray(r * (n + 1), (r + 1) * (n + 1))
        if (![K, ...w].every(Number.isFinite)) return
        expect(w[2]).toBe(0)
        usable++
        for (let point = 0; point < 20; point++) {
          const x = keys.map((_, k) => lo[k] + next() * (hi[k] - lo[k]))
          const value = evaluate(
            root,
            Object.fromEntries(keys.map((key, k) => [key, x[k]]))
          )
          if (!Number.isFinite(value)) continue
          const bound = K + w[0] * x[0] + w[1] * x[1]
          const slack = 1e-9 * Math.max(1, Math.abs(value), Math.abs(K))
          expect(value).toBeLessThanOrEqual(bound + slack)
          checked++
        }
        // the same for the logarithmic form
        const base = (roots.length + r) * (n + 1)
        const [L, ...v] = out.subarray(base, base + n + 1)
        if (![L, ...v].every(Number.isFinite)) return
        logs++
        expect(v[2]).toBe(0)
        for (let point = 0; point < 20; point++) {
          const x = keys.map((_, k) => lo[k] + next() * (hi[k] - lo[k]))
          const value = evaluate(
            root,
            Object.fromEntries(keys.map((key, k) => [key, x[k]]))
          )
          if (!Number.isFinite(value)) continue
          const bound = Math.exp(L + v[0] * x[0] + v[1] * x[1])
          const slack = 1e-9 * Math.max(1, Math.abs(value))
          expect(value).toBeLessThanOrEqual(bound + slack)
        }
      })
    }
    expect(usable).toBeGreaterThan(1000)
    expect(logs).toBeGreaterThan(1000)
    expect(checked).toBeGreaterThan(20000)
  }, 60_000)
})
