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
import {
  BOUND_TOLERANCE,
  compileAffineTargets,
  compileIntervalTargets,
  createRegionBound,
} from './teamIntervalBound'
import { type RegionSearchEvent, searchTeamRegions } from './teamRegionSearch'

function evaluate(node: OptNode, input: Record<string, number>): number {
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
function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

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
  })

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
  })

  it('finds the brute-force optimum with shared items and proves it by exhausting', async () => {
    // two members, three slots; items of a slot are shared between members
    const next = random(11)
    const items = Array.from({ length: 3 }, (_, slot) =>
      Array.from({ length: 5 }, (_, k) => ({
        id: `s${slot}i${k}`,
        atk: Math.round(next() * 50),
        cr: Math.round(next() * 30) / 100,
      }))
    )
    const members = ['m', 'v']
    const inputKeys = members.flatMap((m) => [`${m}.atk`, `${m}.cr`])
    const index = new Map(inputKeys.map((key, i) => [key, i]))
    // objective: m's damage with crit, scaled by v's attack past a threshold
    const objective = prod(
      sum(read('m.atk'), 10),
      sum(1, prod(min(read('m.cr'), 0.8), 1.5)),
      threshold(read('v.atk'), 60, sum(read('v.atk'), 40), 20)
    ) as OptNode
    const constraint = sum(read('v.cr'), 0.05) as OptNode
    const minimum = 0.4
    const variables = members.flatMap((member) =>
      items.map((slotItems, slot) => ({
        member,
        slot,
        candidates: slotItems.map(({ id }) => id),
      }))
    )
    const byId = new Map(items.flat().map((item) => [item.id, item]))
    const contribution = (i: number, id: string) => {
      const vector = new Float64Array(inputKeys.length)
      const item = byId.get(id)!
      const member = variables[i].member
      vector[index.get(`${member}.atk`)!] = item.atk
      vector[index.get(`${member}.cr`)!] = item.cr
      return vector
    }
    const evaluateAssignment = (assignment: Record<string, string[]>) => {
      const input: Record<string, number> = {}
      for (const member of members)
        for (const stat of ['atk', 'cr'] as const)
          input[`${member}.${stat}`] = assignment[member].reduce(
            (total, id) => total + byId.get(id)![stat],
            0
          )
      const value = evaluate(constraint, input)
      return {
        objective: evaluate(objective, input),
        constraints: [value],
        feasible: value >= minimum,
      }
    }
    // independent brute force over distinct assignments
    let optimum = Number.NEGATIVE_INFINITY
    let total = 0
    const choose = (slot: number, picked: Record<string, string[]>) => {
      if (slot === 3) {
        total++
        const result = evaluateAssignment(picked)
        if (result.feasible) optimum = Math.max(optimum, result.objective)
        return
      }
      for (const a of items[slot])
        for (const b of items[slot]) {
          if (a.id === b.id) continue
          choose(slot + 1, {
            m: [...picked['m'], a.id],
            v: [...picked['v'], b.id],
          })
        }
    }
    choose(0, { m: [], v: [] })
    expect(optimum).toBeGreaterThan(0)

    const bound = createRegionBound({
      intervals: compileIntervalTargets([objective, constraint], index),
      inputCount: inputKeys.length,
      contribution,
      minima: [minimum],
    })
    let last: RegionSearchEvent | undefined
    for await (const event of searchTeamRegions({
      variables,
      setsPossible: () => true,
      propagateAllDifferent: true,
      propagateBound: bound.propagate,
      selectCandidate: (domains, i) => {
        const bounds = bound.upperBounds(domains, i)
        return [...bounds].sort((a, b) => b[1] - a[1])[0][0]
      },
      trackCartesian: true,
      verify: evaluateAssignment,
      maxRegions: 100000,
      progressEvery: 100000,
    }))
      last = event
    expect(last?.reason).toBe('exhausted')
    const best = last!.state.best!.evaluation.objective
    expect(Math.abs(best - optimum)).toBeLessThanOrEqual(
      BOUND_TOLERANCE * optimum
    )
    expect(last!.state.counts.verified).toBeLessThan(total)
    expect(
      (last!.state.counts.boundRejected ?? 0) +
        (last!.state.counts.boundPrunedItems ?? 0)
    ).toBeGreaterThan(0)
    const accounting = last!.state.accounting!
    expect(
      BigInt(accounting.checked) +
        BigInt(accounting.excluded) +
        BigInt(accounting.remaining)
    ).toBe(BigInt(accounting.total))
    expect(accounting.remaining).toBe('0')
  })
})
