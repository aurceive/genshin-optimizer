import type { OptNode } from '@genshin-optimizer/gi/wr'

/** 1: nondecreasing, -1: nonincreasing, 2: unknown; absent: independent. */
export type Signs = Map<string, 1 | -1 | 2>
type Interval = [number, number]

function combine(a: 1 | -1 | 2 | undefined, b: 1 | -1 | 2 | undefined) {
  if (a === undefined) return b
  if (b === undefined) return a
  return a === b ? a : 2
}
function merge(target: Signs, source: Signs, flip = false) {
  for (const [k, s] of source) {
    const t = flip && s !== 2 ? (-s as 1 | -1) : s
    target.set(k, combine(target.get(k), t)!)
  }
}

/**
 * Sound monotonicity analysis of folded WR formulas over input intervals.
 * The result says, per input, whether each root is provably nondecreasing,
 * nonincreasing, or unknown in that input while the others stay fixed.
 * Every rule is conservative: undecidable cases yield 2 (unknown).
 */
export function analyzeMonotonicity(
  roots: OptNode[],
  bounds: (key: string) => Interval
): Analysis[] {
  return roots.map(createAnalysis(bounds))
}

export type Analysis = { signs: Signs; interval: Interval }

/** The same analysis, for nodes that are not known at once. */
export function createAnalysis(
  bounds: (key: string) => Interval
): (node: OptNode) => Analysis {
  const memo = new Map<OptNode, Analysis>()
  function visit(n: OptNode): Analysis {
    const cached = memo.get(n)
    if (cached) return cached
    const signs: Signs = new Map()
    let interval: Interval
    const ops = (n.operands as OptNode[]).map(visit)
    switch (n.operation) {
      case 'const':
        interval = [n.value, n.value]
        break
      case 'read':
        interval = bounds(n.path[1])
        signs.set(n.path[1], 1)
        break
      case 'add':
        interval = ops.reduce<Interval>(
          (a, { interval: b }) => [a[0] + b[0], a[1] + b[1]],
          [0, 0]
        )
        ops.forEach((o) => merge(signs, o.signs))
        break
      case 'mul': {
        // equal operands are a power, which is monotone if it is odd
        const powers = new Map<Analysis, number>()
        for (const o of ops) powers.set(o, (powers.get(o) ?? 0) + 1)
        const factors = [...powers].map(([o, n]) => powerOf(o, n))
        interval = factors.reduce<Interval>(
          (a, { interval: b }) => {
            const c = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]
            return [Math.min(...c), Math.max(...c)]
          },
          [1, 1]
        )
        factors.forEach((o, i) => {
          if (!o.signs.size) return
          // sign of the product of the other operands
          const others = factors.filter((_, j) => j !== i)
          const nonneg = others.every(({ interval: [lo] }) => lo >= 0)
          const negatives = others.filter(({ interval: [, hi] }) => hi <= 0)
          const definite = others.every(
            ({ interval: [lo, hi] }) => lo >= 0 || hi <= 0
          )
          if (nonneg) merge(signs, o.signs)
          else if (definite) merge(signs, o.signs, negatives.length % 2 === 1)
          else for (const k of o.signs.keys()) signs.set(k, 2)
        })
        break
      }
      case 'min':
      case 'max':
        interval = [
          Math[n.operation](...ops.map(({ interval: [lo] }) => lo)),
          Math[n.operation](...ops.map(({ interval: [, hi] }) => hi)),
        ]
        // an operand that is never the least (greatest) does not matter
        for (const o of ops)
          if (
            n.operation === 'min'
              ? !(o.interval[0] > interval[1])
              : !(o.interval[1] < interval[0])
          )
            merge(signs, o.signs)
        break
      case 'threshold': {
        const [value, threshold, pass, fail] = ops
        const decided =
          value.interval[0] >= threshold.interval[1]
            ? pass
            : value.interval[1] < threshold.interval[0]
              ? fail
              : undefined
        if (decided) {
          interval = decided.interval
          merge(signs, decided.signs)
          break
        }
        interval = [
          Math.min(pass.interval[0], fail.interval[0]),
          Math.max(pass.interval[1], fail.interval[1]),
        ]
        merge(signs, pass.signs)
        merge(signs, fail.signs)
        const switchSigns: Signs = new Map()
        merge(switchSigns, value.signs)
        merge(switchSigns, threshold.signs, true)
        if (switchSigns.size) {
          // raising `value` can only switch fail -> pass
          if (pass.interval[0] >= fail.interval[1]) merge(signs, switchSigns)
          else if (pass.interval[1] <= fail.interval[0])
            merge(signs, switchSigns, true)
          else for (const k of switchSigns.keys()) signs.set(k, 2)
        }
        break
      }
      case 'res': {
        // res is continuous and nonincreasing on the whole real line
        const r = (x: number) =>
          x < 0 ? 1 - x / 2 : x >= 0.75 ? 1 / (x * 4 + 1) : 1 - x
        interval = [r(ops[0].interval[1]), r(ops[0].interval[0])]
        merge(signs, ops[0].signs, true)
        break
      }
      case 'sum_frac': {
        // a / (a + b) rises with a where b is positive, and falls with b where
        // a is, as long as the denominator does not pass zero
        const [a, b] = ops
        const least = a.interval[0] + b.interval[0]
        const most = a.interval[1] + b.interval[1]
        // where it is zero the value is infinite, unless a is zero as well
        const apart = a.interval[0] > 0 || a.interval[1] < 0
        if (least > 0 || most < 0 || (apart && least === 0)) {
          const corners = a.interval.flatMap((x) =>
            b.interval.map((y) => x / (x + y))
          )
          interval = [Math.min(...corners), Math.max(...corners)]
          mergeTimes(signs, a.signs, b.interval)
          mergeTimes(signs, b.signs, [-a.interval[1], -a.interval[0]])
        } else {
          interval = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]
          for (const k of [...a.signs.keys(), ...b.signs.keys()])
            signs.set(k, 2)
        }
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    // `0 * Infinity` can be anything
    if (Number.isNaN(interval[0]) || Number.isNaN(interval[1]))
      interval = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]
    const result = { signs, interval }
    memo.set(n, result)
    return result
  }
  return visit
}

/** Merges the signs of a factor; the other factor lies in the interval. */
function mergeTimes(target: Signs, source: Signs, [lo, hi]: Interval) {
  if (lo >= 0) merge(target, source)
  else if (hi <= 0) merge(target, source, true)
  else for (const k of source.keys()) target.set(k, 2)
}

/** The analysis of `x ** n`. */
function powerOf(x: Analysis, n: number): Analysis {
  if (n === 1) return x
  const [lo, hi] = x.interval
  const ends = [lo ** n, hi ** n]
  if (n % 2) return { signs: x.signs, interval: [ends[0], ends[1]] }
  const signs: Signs = new Map()
  mergeTimes(signs, x.signs, x.interval)
  return {
    signs,
    interval: [lo < 0 && hi > 0 ? 0 : Math.min(...ends), Math.max(...ends)],
  }
}

/**
 * Per input: 0 — no target depends on it, 1 — every target is nondecreasing,
 * -1 — every target is nonincreasing, 2 — unknown or mixed.
 */
export type InputDirections = Int8Array

/**
 * Combine the monotonicity of all targets (objective and constraints) over the
 * box of every possible input value into one direction per input.
 */
export function inputDirections(
  roots: readonly OptNode[],
  keys: readonly string[],
  lo: Float64Array,
  hi: Float64Array
): InputDirections {
  const index = new Map(keys.map((key, i) => [key, i]))
  const analysis = analyzeMonotonicity([...roots], (key) => {
    const i = index.get(key)
    if (i === undefined) throw new Error(`Unknown input ${key}`)
    return [lo[i], hi[i]]
  })
  const directions = new Int8Array(keys.length)
  for (const { signs } of analysis)
    for (const [key, sign] of signs) {
      const i = index.get(key)!
      const previous = directions[i]
      directions[i] = previous === 0 || previous === sign ? sign : 2
    }
  return directions
}
