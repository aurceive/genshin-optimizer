import type { OptNode } from '@genshin-optimizer/gi/wr'

/**
 * Interval extension of folded WR target formulas.
 *
 * Given, for every compiled input, an interval that contains its value, the
 * returned function produces for every root an interval that contains the
 * root's value at every point of the input box (up to floating-point rounding,
 * which callers absorb with a relative tolerance). Rules:
 * - `add`, `mul`, `min`, `max` use the standard interval operations;
 * - `threshold(a, b, pass, fail)` returns one branch when the comparison is
 *   decided on the whole box and the hull of both branches otherwise;
 * - `res` is continuous and nonincreasing, so its interval is `[res(hi), res(lo)]`;
 * - `a / (a + b)` is monotone when `a >= 0` and `b > 0`; otherwise unbounded.
 * A `NaN` anywhere yields `NaN` bounds, which every caller treats as unknown.
 */
export function compileIntervalTargets(
  roots: readonly OptNode[],
  keyIndex: ReadonlyMap<string, number>
): (lo: Float64Array, hi: Float64Array) => Float64Array {
  const names = new Map<OptNode, [string, string]>()
  let body = ''
  let i = 0
  function emit(lo: string, hi: string): [string, string] {
    const name = `${i++}`
    body += `const l${name}=${lo},h${name}=${hi};\n`
    return [`l${name}`, `h${name}`]
  }
  function visit(n: OptNode): [string, string] {
    const cached = names.get(n)
    if (cached) return cached
    let result: [string, string]
    switch (n.operation) {
      case 'const':
        result = [`(${n.value})`, `(${n.value})`]
        break
      case 'read': {
        if (n.path[0] !== 'dyn') throw new Error(`Unfolded read ${n.path}`)
        const index = keyIndex.get(n.path[1])
        if (index === undefined) throw new Error(`Unknown input ${n.path[1]}`)
        result = [`lo[${index}]`, `hi[${index}]`]
        break
      }
      case 'add': {
        const ops = n.operands.map(visit)
        result = emit(
          ops.map(([l]) => l).join('+'),
          ops.map(([, h]) => h).join('+')
        )
        break
      }
      case 'mul': {
        const ops = n.operands.map(visit)
        result = ops[0]
        for (const [l, h] of ops.slice(1)) {
          const [a, b] = result
          const p = `${a}*${l},${a}*${h},${b}*${l},${b}*${h}`
          result = emit(`Math.min(${p})`, `Math.max(${p})`)
        }
        break
      }
      case 'min':
      case 'max': {
        const ops = n.operands.map(visit)
        result = emit(
          `Math.${n.operation}(${ops.map(([l]) => l).join(',')})`,
          `Math.${n.operation}(${ops.map(([, h]) => h).join(',')})`
        )
        break
      }
      case 'threshold': {
        const [[al, ah], [bl, bh], [pl, ph], [fl, fh]] = n.operands.map(visit)
        // value >= threshold ? pass : fail; NaN comparisons fall to the hull
        result = emit(
          `(${al}>=${bh})?${pl}:(${ah}<${bl})?${fl}:Math.min(${pl},${fl})`,
          `(${al}>=${bh})?${ph}:(${ah}<${bl})?${fh}:Math.max(${ph},${fh})`
        )
        break
      }
      case 'res': {
        const [l, h] = visit(n.operands[0])
        result = emit(`res(${h})`, `res(${l})`)
        break
      }
      case 'sum_frac': {
        const [[al, ah], [bl, bh]] = n.operands.map(visit)
        const ok = `(${al}>=0&&${bl}>0)`
        result = emit(
          `${ok}?${al}/(${al}+${bh}):-Infinity`,
          `${ok}?${ah}/(${ah}+${bl}):Infinity`
        )
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    names.set(n, result)
    return result
  }
  const outputs = roots.map(visit)
  const source = `function res(r){if(r<0)return 1-r/2;else if(r>=0.75)return 1/(r*4+1);return 1-r}
return function(lo,hi){
${body}const out=new Float64Array(${roots.length * 2});
${outputs.map(([l, h], k) => `out[${2 * k}]=${l};out[${2 * k + 1}]=${h};`).join('\n')}
return out}`
  return new Function(source)() as (
    lo: Float64Array,
    hi: Float64Array
  ) => Float64Array
}

/** Relative tolerance of numeric pruning; results are exact up to it. */
export const BOUND_TOLERANCE = 1e-9

/**
 * Numeric propagation for region search. Each variable's candidates add a
 * dense vector to the compiled inputs; inputs of different variables simply
 * add up. Relaxing item uniqueness, the inputs of any completion of a region
 * lie in the box of per-variable minima and maxima, so interval evaluation of
 * the targets over that box bounds every completion.
 *
 * A candidate is removed when, with its variable fixed to it, either the
 * objective cannot exceed the incumbent by more than the relative tolerance or
 * some constraint cannot reach its minimum within the tolerance.
 */
export function createRegionBound(options: {
  /** Output 0 is the objective, output k + 1 the k-th constraint. */
  intervals: (lo: Float64Array, hi: Float64Array) => Float64Array
  inputCount: number
  /** Dense input contribution of each candidate of each variable. */
  contribution: (variable: number, id: string) => Float64Array
  minima: readonly number[]
}) {
  const { intervals, inputCount, contribution, minima } = options
  const constraintFloor = minima.map(
    (minimum) => minimum - BOUND_TOLERANCE * Math.max(1, Math.abs(minimum))
  )
  function prunes(out: Float64Array, incumbent: number | undefined): boolean {
    // comparisons with NaN are false, so unknown bounds never prune
    if (
      incumbent !== undefined &&
      out[1] <= incumbent + BOUND_TOLERANCE * Math.abs(incumbent)
    )
      return true
    return constraintFloor.some((floor, k) => out[2 * k + 3] < floor)
  }
  function box(domains: readonly (readonly string[])[]) {
    const lows: Float64Array[] = []
    const highs: Float64Array[] = []
    const totalLo = new Float64Array(inputCount)
    const totalHi = new Float64Array(inputCount)
    domains.forEach((domain, i) => {
      const low = new Float64Array(inputCount).fill(Number.POSITIVE_INFINITY)
      const high = new Float64Array(inputCount).fill(Number.NEGATIVE_INFINITY)
      for (const id of domain) {
        const values = contribution(i, id)
        for (let k = 0; k < inputCount; k++) {
          if (values[k] < low[k]) low[k] = values[k]
          if (values[k] > high[k]) high[k] = values[k]
        }
      }
      for (let k = 0; k < inputCount; k++) {
        totalLo[k] += low[k]
        totalHi[k] += high[k]
      }
      lows.push(low)
      highs.push(high)
    })
    return { lows, highs, totalLo, totalHi }
  }
  /** Bound on the targets with variable `i` fixed to `id`. */
  function candidateBound(
    b: ReturnType<typeof box>,
    i: number,
    id: string
  ): Float64Array {
    const values = contribution(i, id)
    const lo = new Float64Array(inputCount)
    const hi = new Float64Array(inputCount)
    for (let k = 0; k < inputCount; k++) {
      lo[k] = b.totalLo[k] - b.lows[i][k] + values[k]
      hi[k] = b.totalHi[k] - b.highs[i][k] + values[k]
    }
    return intervals(lo, hi)
  }
  return {
    /** Supported subdomains, or undefined when no completion can improve. */
    propagate(
      domains: readonly (readonly string[])[],
      incumbent: number | undefined
    ): readonly (readonly string[])[] | undefined {
      if (domains.some((domain) => !domain.length)) return undefined
      const b = box(domains)
      if (prunes(intervals(b.totalLo, b.totalHi), incumbent)) return undefined
      const result = domains.map((domain, i) =>
        domain.length === 1
          ? domain
          : domain.filter((id) => !prunes(candidateBound(b, i, id), incumbent))
      )
      return result.some((domain) => !domain.length) ? undefined : result
    },
    /** Objective upper bound of each candidate of variable `i`. */
    upperBounds(
      domains: readonly (readonly string[])[],
      i: number
    ): Map<string, number> {
      const b = box(domains)
      return new Map(
        domains[i].map((id) => [id, candidateBound(b, i, id)[1]] as const)
      )
    },
  }
}
