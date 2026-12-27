import type { OptNode } from '@genshin-optimizer/gi/wr'
import { compileAffineTargets } from './bounds.js'
import { createAnalysis } from './monotonicity.js'

/**
 * Bounds of the objective that fall into one number for each member.
 *
 * Damage of a team is a sum of products, each with factors of several members.
 * With `u_jm` for what member m contributes to the j-th product, compared to
 * some *reference* builds, and with `w_j` for the share of that product there,
 *
 *   objective <= V * sum_j w_j * prod_m u_jm
 *             <= V * prod_m (sum_j w_j * u_jm ** p_m) ** (1 / p_m)
 *
 * where V is the objective of the reference builds and the reciprocals of the
 * *exponents* p_m add up to 1 (Hölder's inequality). Both sides are equal at the reference, and close to it
 * where a member's factors `u_jm` rise and fall together, as they mostly do. So
 * a member's builds can be judged by their own `score`, the sum in the
 * parentheses, no matter what the others wear, and without the slack of taking
 * the best of every stat of the others. The bound is the tighter the smaller
 * the exponent, so small ones are for members whose builds differ in what they
 * are good for, see `exponentChoices`.
 *
 * The targets become such sums once all outputs that depend on set counts only
 * are fixed, see `createSeparable`: conditions are decided then. What remains
 * apart from sums and products is bounded from above: `min` by the operand that
 * is the least at the reference, the concave `a / (a + b)` by its tangent.
 */
export type Separable = {
  /** The objective is at most `value` times every member's `score ** power`. */
  value: number
  members: MemberScore[]
}
export type MemberScore = {
  /** The reciprocal of the member's exponent, 0 if that is infinite. */
  power: number
  /** The score, or a bound of it if given the upper ends of the outputs. */
  score: (
    outputs: ArrayLike<number>,
    stride?: number,
    offset?: number
  ) => number
  /** The objective, at most, with the reference builds of the others, by `value`. */
  gain: MemberScore['score']
  /** A sum of `weight` times a sum of products of outputs, which is 1 at the reference. */
  features: Feature[]
}
type Feature = {
  weight: number
  terms: { factor: number; outputs: number[] }[]
}

/** The outputs in each product, by member, and its factor. */
type Product = { factor: number; outputs: number[][] }
/** A sum of products that is the node (`exact`) or an upper bound of it. */
type Sum = { products: Map<string, Product>; exact: boolean }

/**
 * Prepares such bounds for an objective that reads the outputs of members.
 * `fixed` tells the outputs that only depend on set counts. The result gives
 * undefined for a reference near which the objective is no such sum.
 */
export function createSeparable(
  objective: OptNode,
  /** Member and index of the output that a node reads. */
  outputOf: (path: string) => [member: number, index: number],
  fixed: readonly (readonly boolean[])[],
  lo: readonly ArrayLike<number>[],
  hi: readonly ArrayLike<number>[]
) {
  const memberCount = fixed.length
  const analyze = createAnalysis((path) => {
    const [m, i] = outputOf(path)
    return [lo[m][i], hi[m][i]]
  })
  /** Raised if the objective cannot be written as such a sum. */
  class Unsupported extends Error {}

  return function separate(
    reference: readonly ArrayLike<number>[],
    value: number,
    exponents: readonly number[] = fixed.map(() => memberCount)
  ): Separable | undefined {
    try {
      return build(reference, value, exponents)
    } catch (error) {
      if (error instanceof Unsupported) return undefined
      throw error
    }
  }

  function build(
    reference: readonly ArrayLike<number>[],
    value: number,
    exponents: readonly number[]
  ): Separable {
    if (!(value > 0)) throw new Unsupported()
    const at = ({ products }: Sum) => {
      let total = 0
      for (const { factor, outputs } of products.values())
        total += outputs.reduce(
          (x, list, m) => list.reduce((x, i) => x * reference[m][i], x),
          factor
        )
      return total
    }
    const none = () => fixed.map((): number[] => [])
    const number = (factor: number): Sum => ({
      products: new Map(factor ? [['', { factor, outputs: none() }]] : []),
      exact: true,
    })
    const keyOf = (outputs: number[][]) => {
      const parts = outputs.map((list) => list.join())
      return parts.some((part) => part) ? parts.join('|') : ''
    }
    function addTo(to: Map<string, Product>, { factor, outputs }: Product) {
      const key = keyOf(outputs)
      const known = to.get(key)
      to.set(key, { factor: factor + (known?.factor ?? 0), outputs })
    }
    function add(sums: Sum[], times = 1): Sum {
      const products = new Map<string, Product>()
      for (const sum of sums)
        for (const { factor, outputs } of sum.products.values())
          addTo(products, { factor: factor * times, outputs })
      return { products, exact: sums.every(({ exact }) => exact) }
    }
    function multiply(a: Sum, b: Sum): Sum {
      const products = new Map<string, Product>()
      for (const x of a.products.values())
        for (const y of b.products.values())
          addTo(products, {
            factor: x.factor * y.factor,
            outputs: x.outputs.map((list, m) =>
              [...list, ...y.outputs[m]].sort((i, j) => i - j)
            ),
          })
      if (products.size > MAX_PRODUCTS) throw new Unsupported()
      return { products, exact: a.exact && b.exact }
    }
    /** The value of a node that must be the same for all builds. */
    function constantOf(node: OptNode): number {
      const sum = visit(node)
      if (!sum.exact || [...sum.products.keys()].some((key) => key))
        throw new Unsupported()
      return at(sum)
    }
    const isPositive = (node: OptNode) => analyze(node).interval[0] >= 0
    const done = new Map<OptNode, Sum>()
    function visit(node: OptNode): Sum {
      let result = done.get(node)
      if (!result) {
        result = compute(node)
        done.set(node, result)
      }
      return result
    }
    function compute(node: OptNode): Sum {
      const operands = node.operands as OptNode[]
      switch (node.operation) {
        case 'const':
          return number(node.value)
        case 'read': {
          const [m, i] = outputOf(node.path[1])
          if (fixed[m][i]) return number(reference[m][i])
          // products are compared, so no factor may change its sign
          if (!(lo[m][i] >= 0)) throw new Unsupported()
          const outputs = none()
          outputs[m].push(i)
          return {
            products: new Map([[keyOf(outputs), { factor: 1, outputs }]]),
            exact: true,
          }
        }
        case 'add':
          return add(operands.map(visit))
        case 'mul': {
          const sums = operands.map(visit)
          // x <= a and y <= b give x * y <= a * b only if nothing is negative
          if (sums.some(({ exact }) => !exact) && !operands.every(isPositive))
            throw new Unsupported()
          return sums.reduce(multiply)
        }
        case 'min': {
          const sums = operands.map(visit)
          const values = sums.map(at)
          const least = sums[values.indexOf(Math.min(...values))]
          if (!least) throw new Unsupported()
          return { ...least, exact: sums.length === 1 && least.exact }
        }
        case 'threshold':
          return visit(
            constantOf(operands[0]) >= constantOf(operands[1])
              ? operands[2]
              : operands[3]
          )
        case 'res': {
          const r = constantOf(operands[0])
          return number(r < 0 ? 1 - r / 2 : r >= 0.75 ? 1 / (r * 4 + 1) : 1 - r)
        }
        case 'sum_frac': {
          const b = constantOf(operands[1])
          if (!(b > 0) || !isPositive(operands[0])) throw new Unsupported()
          const a = visit(operands[0])
          const x = Math.max(0, at(a))
          // the tangent at x
          return {
            products: add([
              number((x / (x + b)) ** 2),
              add([a], b / (x + b) ** 2),
            ]).products,
            exact: false,
          }
        }
        default:
          throw new Unsupported()
      }
    }

    // what is subtracted is left out, which only raises the bound
    const products = [...visit(objective).products.values()].filter(
      ({ factor }) => factor > 0
    )
    if (!products.length) throw new Unsupported()

    // Products that differ in the factors of one member only stay together as
    // one sum for this member, which may then lack some of its outputs.
    const lacking = fixed.map(
      (_, m) =>
        products.filter(({ outputs }) =>
          outputs[m].some((i) => !(reference[m][i] > 0))
        ).length
    )
    const summed = fixed
      .map((_, m) => m)
      .sort(
        (a, b) => lacking[b] - lacking[a] || fixed[b].length - fixed[a].length
      )[0]
    const groups = new Map<string, Product[]>()
    for (const product of products) {
      const key = keyOf(
        product.outputs.map((list, m) => (m === summed ? [] : list))
      )
      const group = groups.get(key)
      if (group) group.push(product)
      else groups.set(key, [product])
    }
    const features = fixed.map(() => new Map<string, Feature>())
    for (const group of groups.values()) {
      const own = fixed.map((_, m) =>
        normalize(
          m,
          m === summed
            ? group.map(({ factor, outputs }) => ({
                factor,
                outputs: outputs[m],
              }))
            : [{ factor: 1, outputs: group[0].outputs[m] }]
        )
      )
      const weight = own.reduce((x, { scale }) => x * scale, 1 / value)
      own.forEach(({ terms, key }, m) => {
        const known = features[m].get(key)
        if (known) known.weight += weight
        else features[m].set(key, { weight, terms })
      })
    }
    return {
      value,
      members: features.map((map, m) =>
        memberScore([...map.values()], exponents[m])
      ),
    }

    /** The sum divided by what it is at the reference. */
    function normalize(m: number, terms: Feature['terms']) {
      const sumAt = (outputs: ArrayLike<number>) =>
        terms.reduce(
          (sum, { factor, outputs: list }) =>
            sum + list.reduce((x, i) => x * outputs[i], factor),
          0
        )
      // any scale gives a bound, if none so good, where the reference has none
      const scale = sumAt(reference[m]) || sumAt(hi[m]) * LACKING || 1
      const scaled = terms.map(({ factor, outputs }) => ({
        factor: factor / scale,
        outputs,
      }))
      const key = scaled
        .map(
          ({ factor, outputs }) => `${factor.toPrecision(11)}*${outputs.join()}`
        )
        .sort()
        .join('+')
      return { scale, terms: scaled, key }
    }
  }

  function memberScore(features: Feature[], exponent: number): MemberScore {
    // Written out it is several times faster than going through the features.
    const sums = features.map(({ weight, terms }) => {
      const sum = terms.map(({ factor, outputs }) =>
        [`${factor}`, ...outputs.map((i) => `o[${i}*s+a]`)].join('*')
      )
      return { weight, sum: sum.join('+') }
    })
    const compile = (power: number) =>
      new Function(`return function(o,s=1,a=0){let x,t=0;
${sums
  .map(
    ({ weight, sum }) =>
      `x=${sum};t+=${weight}*${Array(power).fill('x').join('*')};`
  )
  .join('\n')}
return t}`)()
    return {
      power: 1 / exponent,
      features,
      score: compile(Number.isFinite(exponent) ? exponent : 1),
      gain: compile(1),
    }
  }
}

const EXPONENTS = [1, 2, 3, 4, 6, 12]
/** All exponents for so many members, equal ones first. */
export function exponentChoices(memberCount: number): number[][] {
  const equal = Array.from({ length: memberCount }, () => memberCount)
  const choices = [equal]
  function choose(list: number[], rest: number) {
    if (list.length === memberCount) {
      if (!rest && list.some((x) => x !== memberCount)) choices.push(list)
      return
    }
    // in twelfths, as their sum has to be exact
    for (const exponent of EXPONENTS)
      if (12 / exponent <= rest)
        choose([...list, exponent], rest - 12 / exponent)
  }
  choose([], 12)
  return choices
}

/** More products than this would make every bound slow. */
const MAX_PRODUCTS = 5000
/** What outputs are compared to that are zero at the reference, by their most. */
const LACKING = 0.1

/**
 * Linear bounds of the logarithm of a member's score, in the layout of
 * `compileAffineTargets` for one target, the plain linear bound being unknown.
 *
 * The logarithms of the outputs have such bounds, those of products add up, and
 * those of sums follow from chords of the exponentials. That is what
 * `compileAffineTargets` would do with the whole score, with far less work, as
 * the outputs are few and shared by most terms.
 */
export function createScoreForms(
  outputs: readonly OptNode[],
  keyIndex: ReadonlyMap<string, number>,
  linearized: ReadonlySet<number>
) {
  const inputCount = keyIndex.size
  const stride = inputCount + 1
  const inputs = [...linearized]
  const d = inputs.length
  const size = d + 1
  const count = outputs.length
  const affine = compileAffineTargets(outputs, keyIndex, linearized, true)

  /** Of the score, or of the gain if `exponent` is 1. */
  return function formsOf(
    { features, score, gain }: MemberScore,
    exponent: number
  ) {
    const worth = exponent === 1 ? gain : score
    const used = new Set(
      features.flatMap(({ terms }) => terms.flatMap(({ outputs }) => outputs))
    )
    // forms relative to the centre: the constant, then the slopes
    const logs = new Float64Array(count * size)
    const mid = new Float64Array(d)
    const radius = new Float64Array(d)
    /** The point, relative to the centre. */
    const at = new Float64Array(d)
    const total = new Float64Array(size)
    const most = new Float64Array(count)
    const sums = features.map(({ weight, terms }) => ({
      constant: Math.log(weight),
      terms: terms.map(({ factor, outputs }) => ({
        constant: Math.log(factor),
        outputs,
      })),
      parts: new Float64Array(terms.length * size),
    }))
    const powers = new Float64Array(features.length * size)
    const shares = new Float64Array(
      Math.max(features.length, ...features.map(({ terms }) => terms.length))
    )
    const mean = new Float64Array(size)
    const slopes = new Float64Array(size)
    /**
     * Writes a bound of `log(sum(exp(form)))` of these `n` forms to `to`.
     *
     * With the mean of the forms taken out, every `exp(form - mean)` lies below
     * its chord over the box, and the logarithm of the sum of the chords lies
     * below its tangent at the point.
     */
    function addUp(
      forms: Float64Array,
      n: number,
      to: Float64Array,
      start: number
    ) {
      let top = Number.NEGATIVE_INFINITY
      for (let j = 0; j < n; j++)
        if (forms[j * size] > top) top = forms[j * size]
      if (n === 1 || !Number.isFinite(top)) {
        for (let k = 0; k < size; k++) to[start + k] = forms[k]
        return
      }
      let sum = 0
      for (let j = 0; j < n; j++) {
        shares[j] = Math.exp(forms[j * size] - top)
        sum += shares[j]
      }
      mean.fill(0)
      slopes.fill(0)
      for (let j = 0; j < n; j++) {
        shares[j] /= sum
        for (let k = 1; k < size; k++)
          mean[k] += shares[j] * forms[j * size + k]
      }
      // the sum of the chords, at the centre 1 or a little more
      let constant = 0
      for (let j = 0; j < n; j++) {
        let spread = 0
        for (let k = 1; k < size; k++)
          spread += Math.abs(forms[j * size + k] - mean[k]) * radius[k - 1]
        const up = Math.exp(spread)
        constant += (shares[j] * (up + 1 / up)) / 2
        const slope =
          shares[j] * (spread > 1e-4 ? (up - 1 / up) / (2 * spread) : 1)
        for (let k = 1; k < size; k++)
          slopes[k] += slope * (forms[j * size + k] - mean[k])
      }
      let there = 0
      for (let k = 1; k < size; k++) there += slopes[k] * at[k - 1]
      const value = constant + there
      to[start] = top + Math.log(sum * value) - there / value
      for (let k = 1; k < size; k++) to[start + k] = mean[k] + slopes[k] / value
    }
    return (lo: Float64Array, hi: Float64Array, point?: Float64Array) => {
      const forms = affine(lo, hi, point)
      for (let k = 0; k < d; k++) {
        const a = lo[inputs[k]]
        const b = hi[inputs[k]]
        mid[k] = (a + b) / 2
        radius[k] = (b - a) / 2
        at[k] = point ? Math.min(b, Math.max(a, point[inputs[k]])) - mid[k] : 0
      }
      for (const i of used) {
        const from = (count + i) * stride
        let constant = forms[from]
        for (let k = 0; k < d; k++) {
          const slope = forms[from + 1 + inputs[k]]
          logs[i * size + 1 + k] = slope
          constant += slope * mid[k]
        }
        logs[i * size] = constant
      }
      for (let j = 0; j < sums.length; j++) {
        const { constant, terms, parts } = sums[j]
        parts.fill(0)
        for (let t = 0; t < terms.length; t++) {
          const { constant, outputs } = terms[t]
          for (const i of outputs)
            for (let k = 0; k < size; k++)
              parts[t * size + k] += logs[i * size + k]
          parts[t * size] += constant
        }
        addUp(parts, terms.length, powers, j * size)
        for (let k = 0; k < size; k++) powers[j * size + k] *= exponent
        powers[j * size] += constant
      }
      addUp(powers, sums.length, total, 0)
      // on a wide box the greatest value may be the better bound
      for (let i = 0; i < count; i++) {
        most[i] = forms[i * stride]
        for (let k = 0; k < d; k++) {
          const slope = forms[i * stride + 1 + inputs[k]]
          most[i] += slope * mid[k] + Math.abs(slope) * radius[k]
        }
      }
      const flat = Math.log(worth(most))
      let there = total[0]
      for (let k = 0; k < d; k++) there += total[k + 1] * at[k]
      // so it is where the exponentials overflow
      if (!(there <= flat)) {
        total.fill(0)
        total[0] = flat
      }
      const result = new Float64Array(2 * stride)
      result[0] = Number.POSITIVE_INFINITY
      let constant = total[0]
      for (let k = 0; k < d; k++) {
        constant -= total[k + 1] * mid[k]
        result[stride + 1 + inputs[k]] = total[k + 1]
      }
      result[stride] = constant
      return result
    }
  }
}
