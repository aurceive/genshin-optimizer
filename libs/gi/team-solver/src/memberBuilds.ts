import type { TeamModel } from './model.js'
import { paretoRows } from './pareto.js'

/** What to look for among a member's builds. */
export type BuildGoal = {
  /**
   * How the goal depends on each input: 1 — never falls, -1 — never rises,
   * 2 — unknown. Must hold for all reachable inputs.
   */
  directions: ArrayLike<number>
  /** The inputs that matter; builds are not compared by any other. */
  inputs: readonly number[]
  /** Upper bound of the goal when this member's inputs lie in the box. */
  upper: (lo: Float64Array, hi: Float64Array) => number
  /**
   * Linear upper bounds of the goal's targets for this member's inputs in the
   * box and as many of their logarithms, in the layout of
   * `compileAffineTargets`: `stride` numbers per form.
   */
  linear?: {
    targets: number
    stride: number
    forms: (
      lo: Float64Array,
      hi: Float64Array,
      point?: Float64Array
    ) => ArrayLike<number>
    /** Bound of the goal, given bounds of its targets. */
    limit: (targets: Float64Array) => number
  }
  /** Whether builds with these set counts are wanted at all. */
  accepts?: (counts: Float64Array) => boolean
  /** Builds whose bound does not exceed this are not wanted. */
  threshold: () => number
  /** Called with each build and its inputs, which the next call overwrites. */
  found: (ids: string[], inputs: Float64Array) => void
  /**
   * Called with many builds at once, by the least and the most that each input
   * is in any of them. True if they need no closer look.
   */
  cover?: (least: Float64Array, most: Float64Array) => boolean
  /**
   * Go on with only this many partial builds, those with the highest bounds.
   * Finds good builds quickly, but may miss the best ones.
   */
  beam?: number
  /** With `beam`: how many plans to try, those with the highest bounds. */
  beamPlans?: number
}

const SLOTS = 5
/**
 * Partial builds are compared with this many strong ones. Comparing all pairs
 * takes longer than going on with a few more builds.
 */
const EFFORT = 300
/**
 * When comparing this many partial builds or more leaves over this share, it
 * does not pay, and the plan is finished build by build.
 */
const WIDE = 2000
const WIDE_SHARE = 0.7
/** Builds left from which on it pays to compute linear bounds again. */
const RENEW = 30
/** Plans with this many builds are not divided any more. */
const FEW = 300
/** How often the bound of a plan is tightened. */
const ROOT_STEPS = 4
/** Plans tried when only a good build is needed. */
const BEAM_PLANS = 40

/** Plans with more builds than this are done in so many pieces. */
const LARGE = 1e7
const PIECES = 24

/** Groups of this many pieces are filled slot by slot. */
const NAMED = 3

/** Every split of the five slots into groups. */
const SPLITS: readonly (readonly (readonly number[])[])[] = (() => {
  let splits: number[][][] = [[]]
  for (let slot = 0; slot < SLOTS; slot++)
    splits = splits.flatMap((split) => [
      ...split.map((_, g) =>
        split.map((group, i) => (i === g ? [...group, slot] : group))
      ),
      [...split, [slot]],
    ])
  return splits
})()

type Item = { id: string; set: string; row: number[] }
/** Ranges of rows of stats. */
type Box = { lo: Float64Array; hi: Float64Array }
/** Alternatives for one or more slots. */
type Part = Box & {
  slots: readonly number[]
  /** Artifacts of each alternative, by `slots`. */
  ids: string[][]
  /** Rows of stats. */
  data: Float64Array
  /** Sets that no other part may use, as rows of 32-bit words. */
  masks?: Int32Array
  /** The set of each alternative if its pieces must be counted, or ''. */
  counted?: string[]
}
/**
 * Linear bounds of targets and of their logarithms, one of each by target. What
 * is known is in `base`, `scores[s]` has a row of every part s for each bound,
 * and `most[s]` the most that the parts s, s + 1, ... add.
 */
type LinearBounds = {
  base: Float64Array
  scores: Float64Array[]
  most: Float64Array[]
}
type Claim = { set: string; input: number; pieces: number }
/** Builds to enumerate, in plain data so that another thread can do it. */
export type Plan = {
  claims: readonly Claim[]
  /** The groups of slots, for a member with set rules: an index of `SPLITS`. */
  split?: number
  /** The set of each slot or group, undefined for any other set. */
  sets: readonly (string | undefined)[]
  bound: number
  /** Only every `of`-th alternative of the first part, from `from` on. */
  slice?: { from: number; of: number }
  /** Likely stats of parts s, s + 1, ... in a good build, for every s. */
  typical: Float64Array[]
}
/** All builds of a member that can be wanted, divided into plans. */
export type BuildPlans = {
  /** The most promising first: a good build spares the plans after it. */
  plans: () => Plan[]
  run: (plan: Plan) => void
}

/**
 * Enumerate a member's builds in three respects at once: only builds whose
 * bound exceeds the goal's threshold, only those obeying the set rules, and of
 * builds that can replace each other only the best.
 *
 * Partial builds add up stats slot by slot, so one that is no better in any
 * input than another, and can be completed in the same ways, can be dropped.
 * Set bonuses are what makes partial builds incomparable, so they are fixed
 * before the stats are looked at: the search is repeated for every choice of
 * sets that give a bonus (a *plan*), and inside a plan only stats remain.
 *
 * The goal may depend on set counts only by comparing them with `thresholds`,
 * which are 2 or more, so a build has at most two sets with a bonus.
 */
export function createBuildSearch(
  model: TeamModel,
  thresholds: readonly number[]
) {
  const inputCount = model.inputCount
  const isFree = (allowed: ReadonlySet<number>) =>
    [0, 1, 2, 3, 4, 5].every((n) => allowed.has(n))
  const members = model.pools.map((pools, m) => {
    const rules = model.setRules(m)
    const sets = [...new Set(pools.flatMap((pool) => pool.map(model.set)))]
    const counts = new Map(
      model.countInputs(m).map(({ input, set }) => [set, input])
    )
    return {
      rules,
      sets,
      counts,
      ruled:
        !isFree(rules.rainbow) ||
        sets.some((set) => !isFree(rules.allowed(set))),
    }
  })
  /** How many of the thresholds a set count reaches. */
  const levelOf = (pieces: number) =>
    thresholds.filter((at) => pieces >= at).length

  function setup(m: number, banned: ReadonlySet<string>, goal: BuildGoal) {
    const { counts } = members[m]
    const isCount = new Set(counts.values())
    const inputs = goal.inputs.filter((k) => !isCount.has(k))
    const d = inputs.length
    const dirs = inputs.map((k) => goal.directions[k])
    const pools = model.pools[m].map((pool, slot): Item[] =>
      pool
        .filter((id) => !banned.has(id))
        .map((id) => {
          const values = model.contribution(m, slot, id)
          return { id, set: model.set(id), row: inputs.map((k) => values[k]) }
        })
    )
    const lo = new Float64Array(inputCount)
    const hi = new Float64Array(inputCount)
    const boxLo = new Float64Array(inputCount)
    const boxHi = new Float64Array(inputCount)
    const point = new Float64Array(inputCount)
    const readCounts = [...counts].flatMap(([set, input]) =>
      goal.inputs.includes(input) ? [{ set, input }] : []
    )
    /** Sets the set counts of a plan; false if such builds are not wanted. */
    function claim(plan: readonly Claim[]): boolean {
      for (const values of [lo, hi, boxLo, boxHi]) {
        for (const input of counts.values()) values[input] = 0
        for (const { input, pieces } of plan) values[input] = pieces
      }
      return goal.accepts?.(lo) ?? true
    }
    /** Bound of the builds with these stats so far and at most this rest. */
    function boundOf(
      row: ArrayLike<number>,
      restLo: ArrayLike<number>,
      restHi: ArrayLike<number>
    ) {
      for (let k = 0; k < d; k++) {
        const a = row[k] + restLo[k]
        const b = row[k] + restHi[k]
        lo[inputs[k]] = dirs[k] === 1 ? b : a
        hi[inputs[k]] = dirs[k] === -1 ? a : b
      }
      return goal.upper(lo, hi)
    }
    /**
     * Bounds that see how the stats of one artifact combine, where `boundOf`
     * takes the best of every stat: for the builds with these stats so far and
     * any rows of the parts from `first` on. They are tightest where these add
     * up to the `typical` stats, and hold as well after some of the parts.
     */
    function linearBounds(
      row: ArrayLike<number>,
      parts: readonly Part[],
      first: number,
      restLo: ArrayLike<number>,
      restHi: ArrayLike<number>,
      typical: ArrayLike<number>
    ): LinearBounds | undefined {
      const { linear } = goal
      // without stats there is nothing to combine
      if (!linear || !d) return undefined
      for (let k = 0; k < d; k++) {
        boxLo[inputs[k]] = row[k] + restLo[k]
        boxHi[inputs[k]] = row[k] + restHi[k]
        point[inputs[k]] = row[k] + typical[k]
      }
      const forms = linear.forms(boxLo, boxHi, point)
      const { targets, stride } = linear
      const count = 2 * targets
      const base = new Float64Array(count)
      const scores: Float64Array[] = []
      const most: Float64Array[] = []
      most[parts.length] = new Float64Array(count)
      for (let s = parts.length - 1; s >= first; s--) {
        const { data, ids } = parts[s]
        const size = ids.length
        scores[s] = new Float64Array(count * size)
        most[s] = new Float64Array(count)
        for (let t = 0; t < count; t++) {
          let best = Number.NEGATIVE_INFINITY
          for (let i = 0; i < size; i++) {
            let score = 0
            for (let k = 0; k < d; k++)
              score += forms[t * stride + 1 + inputs[k]] * data[i * d + k]
            scores[s][t * size + i] = score
            if (score > best) best = score
          }
          most[s][t] = most[s + 1][t] + best
        }
      }
      for (let t = 0; t < count; t++) {
        base[t] = forms[t * stride]
        for (let k = 0; k < d; k++)
          base[t] += forms[t * stride + 1 + inputs[k]] * row[k]
      }
      return { base, scores, most }
    }
    const targetBounds = new Float64Array(goal.linear?.targets ?? 0)
    /** Bound of the builds that go on with row i of part s. */
    function linearBound(
      { base, scores, most }: LinearBounds,
      s: number,
      i: number
    ) {
      const targets = targetBounds.length
      const size = scores[s].length / (2 * targets)
      for (let t = 0; t < 2 * targets; t++) {
        let total = base[t] + scores[s][t * size + i] + most[s + 1][t]
        // no linear bound of this target
        if (!Number.isFinite(total)) total = Number.POSITIVE_INFINITY
        if (t < targets) targetBounds[t] = total
        else {
          const bound = Math.exp(total)
          if (bound < targetBounds[t - targets])
            targetBounds[t - targets] = bound
        }
      }
      return goal.linear!.limit(targetBounds)
    }
    /** The same bounds once row i of part s is taken. */
    const goOn = (bounds: LinearBounds, s: number, i: number): LinearBounds => {
      const size = bounds.scores[s].length / bounds.base.length
      return {
        ...bounds,
        base: bounds.base.map((x, t) => x + bounds.scores[s][t * size + i]),
      }
    }
    /**
     * Bound of all builds of these parts, and what the stats of parts s, s + 1,
     * ... add up to in the builds that the bound is about.
     */
    function rootBound(
      parts: readonly Part[],
      steps = ROOT_STEPS
    ): Pick<Plan, 'bound' | 'typical'> & { slopes?: Float64Array } {
      const { restLo, restHi } = suffixes(parts, d)
      const none = new Float64Array(d)
      let bound = boundOf(none, restLo[0], restHi[0])
      const typical = restLo.map((x, s) =>
        x.map((value, k) => (value + restHi[s][k]) / 2)
      )
      const { linear } = goal
      if (!linear || !d) return { bound, typical }
      for (let k = 0; k < d; k++) {
        boxLo[inputs[k]] = restLo[0][k]
        boxHi[inputs[k]] = restHi[0][k]
      }
      const { targets, stride } = linear
      const best = new Float64Array(targets).fill(Number.POSITIVE_INFINITY)
      const most = parts.map(() => 0)
      // without anything to beat the bounds only have to put plans in order
      // and those that are divided later get better ones then
      if (
        goal.threshold() === Number.NEGATIVE_INFINITY ||
        goal.beam === undefined
      )
        steps = 1
      const slopes = new Float64Array(d)
      for (let step = 0; step < steps && hopeful(bound); step++) {
        for (let k = 0; k < d; k++) point[inputs[k]] = typical[0][k]
        const forms = linear.forms(boxLo, boxHi, point)
        for (let f = 0; f < 2 * targets; f++) {
          let total = forms[f * stride]
          parts.forEach(({ data }, s) => {
            let top = Number.NEGATIVE_INFINITY
            for (let i = 0; i < data.length; i += d) {
              let score = 0
              for (let k = 0; k < d; k++)
                score += forms[f * stride + 1 + inputs[k]] * data[i + k]
              if (score > top) {
                top = score
                if (f === targets) most[s] = i
              }
            }
            total += top
          })
          const t = f % targets
          const value = f < targets ? total : Math.exp(total)
          if (value < best[t]) best[t] = value
        }
        for (let k = 0; k < d; k++)
          slopes[k] = Math.abs(forms[targets * stride + 1 + inputs[k]])
        const value = linear.limit(best)
        if (value < bound) bound = value
        // go towards the build that the bound allows (Frank-Wolfe)
        const share = 2 / (step + 3)
        for (let k = 0; k < d; k++) {
          let rest = 0
          for (let s = parts.length - 1; s >= 0; s--) {
            rest += parts[s].data[most[s] + k]
            typical[s][k] += share * (rest - typical[s][k])
          }
        }
      }
      return { bound, typical, slopes }
    }
    /** May a build with this bound be wanted? NaN is unknown: it may. */
    const hopeful = (bound: number) => !(bound <= goal.threshold())
    /** Partial builds that can be completed in the same ways. */
    type Layer = {
      data: Float64Array
      ids: string[][]
      masks: Int32Array
      held: ReadonlyMap<string, number>[]
    }
    /**
     * Enumerate the builds of a plan: one alternative of every part. `words` is
     * the size of the masks, `mask` holds the sets that are taken from the
     * start; `limits` says how many thresholds each counted set may reach.
     */
    function run(
      { claims, bound, typical, slice }: Plan,
      parts: readonly Part[],
      words: number,
      mask: Int32Array | undefined,
      limits: ReadonlyMap<string, number>
    ) {
      if (!hopeful(bound)) return
      claim(claims)
      const { beam } = goal
      const { restLo, restHi } = suffixes(parts, d)
      const order = parts.flatMap(({ slots }) => slots)
      const sum = new Float64Array(d)
      const free = (part: Part, i: number, masks: Int32Array, p: number) => {
        if (part.masks)
          for (let w = 0; w < words; w++)
            if (part.masks[i * words + w] & masks[p * words + w]) return false
        return true
      }
      /** The counted sets with one more piece, or undefined if too many. */
      function holding(before: ReadonlyMap<string, number>, set: string) {
        if (!set) return before
        const pieces = (before.get(set) ?? 0) + 1
        if (levelOf(pieces) > limits.get(set)!) return undefined
        return new Map(before).set(set, pieces)
      }
      function report(list: readonly string[], row: ArrayLike<number>) {
        const ids = new Array<string>(SLOTS)
        order.forEach((slot, i) => {
          ids[slot] = list[i]
        })
        for (let k = 0; k < d; k++) lo[inputs[k]] = row[k]
        goal.found(ids, lo)
      }
      /** Builds that the parts s, s + 1, ... make up. */
      const sizes = [1]
      for (const { ids } of [...parts].reverse())
        sizes.unshift(sizes[0] * ids.length)
      /**
       * All completions of one partial build. The bounds of a shorter one hold
       * for it; tighter ones take long and are computed for many builds only.
       */
      function finish(
        s: number,
        row: Float64Array,
        list: readonly string[],
        masks: Int32Array,
        held: ReadonlyMap<string, number>,
        known?: LinearBounds
      ) {
        const part = parts[s]
        const last = s === parts.length - 1
        let rows: number[] = []
        for (let i = 0; i < part.ids.length; i++)
          if (
            free(part, i, masks, 0) &&
            (!known || hopeful(linearBound(known, s, i)))
          )
            rows.push(i)
        let linear = known
        if (rows.length * sizes[s + 1] >= RENEW) {
          linear = linearBounds(row, parts, s, restLo[s], restHi[s], typical[s])
          if (linear)
            rows = rows.filter((i) => hopeful(linearBound(linear!, s, i)))
        }
        const next = new Float64Array(d)
        for (const i of rows) {
          const holds = holding(held, part.counted?.[i] ?? '')
          if (!holds) continue
          for (let k = 0; k < d; k++) next[k] = row[k] + part.data[i * d + k]
          if (!hopeful(boundOf(next, restLo[s + 1], restHi[s + 1]))) continue
          const ids = [...list, ...part.ids[i]]
          if (last) report(ids, next)
          else
            finish(
              s + 1,
              next.slice(),
              ids,
              part.masks
                ? masks.map((x, w) => x | part.masks![i * words + w])
                : masks,
              holds,
              linear && goOn(linear, s, i)
            )
        }
      }

      let layer: Layer = {
        data: new Float64Array(d),
        ids: [[]],
        masks: mask ?? new Int32Array(words),
        held: [new Map()],
      }
      for (let s = 0; s < parts.length; s++) {
        const part = parts[s]
        const rest = parts.slice(s + 1)
        const { ids: lists, masks: taken, held } = layer
        const rows: number[] = []
        const from: number[] = []
        const added: number[] = []
        const bounds: number[] = []
        const states = new Map<string, number>()
        const state: number[] = []
        const holds: ReadonlyMap<string, number>[] = []
        for (let p = 0; p < lists.length; p++) {
          const row = layer.data.subarray(p * d, (p + 1) * d)
          const linear = linearBounds(
            row,
            parts,
            s,
            restLo[s],
            restHi[s],
            typical[s]
          )
          const known = new Map<
            string,
            { held: ReadonlyMap<string, number>; id: number } | undefined
          >()
          for (let i = 0; i < part.ids.length; i++) {
            if (slice && !s && i % slice.of !== slice.from) continue
            const tighter = linear && linearBound(linear, s, i)
            if (tighter !== undefined && !hopeful(tighter)) continue
            if (!free(part, i, taken, p)) continue
            const set = part.counted?.[i] ?? ''
            if (!known.has(set)) {
              const after = holding(held[p], set)
              const key =
                after &&
                [...after]
                  .map(([name, n]) => `${name}:${n}`)
                  .sort()
                  .join()
              if (key !== undefined && !states.has(key))
                states.set(key, states.size)
              known.set(set, after && { held: after, id: states.get(key!)! })
            }
            const hold = known.get(set)
            if (!hold) continue
            for (let k = 0; k < d; k++) sum[k] = row[k] + part.data[i * d + k]
            const bound = boundOf(sum, restLo[s + 1], restHi[s + 1])
            if (!hopeful(bound)) continue
            for (let k = 0; k < d; k++) rows.push(sum[k])
            from.push(p)
            added.push(i)
            state.push(hold.id)
            holds.push(hold.held)
            bounds.push(tighter! < bound ? tighter! : bound)
          }
        }
        const size = from.length
        if (!size) return
        const masks = new Int32Array(size * words)
        for (let i = 0; i < size; i++)
          for (let w = 0; w < words; w++)
            masks[i * words + w] =
              taken[from[i] * words + w] |
              (part.masks?.[added[i] * words + w] ?? 0)
        const data = new Float64Array(rows)
        const open = rest.filter((other) => other.masks).length
        let kept = paretoRows({
          data,
          size,
          d,
          directions: dirs,
          group: state,
          exclusive:
            words && open ? { masks, words, witnesses: open + 1 } : undefined,
          effort: EFFORT,
        })
        const wide = size > WIDE && kept.length > size * WIDE_SHARE
        if (beam !== undefined && kept.length > beam)
          kept = kept.sort((a, b) => bounds[b] - bounds[a]).slice(0, beam)
        const ids = kept.map((i) => [...lists[from[i]], ...part.ids[added[i]]])
        // the last layers are the widest and are not compared any more
        if (beam === undefined && rest.length && (wide || rest.length === 1)) {
          kept.forEach((i, j) => {
            if (hopeful(bounds[i]))
              finish(
                s + 1,
                data.slice(i * d, (i + 1) * d),
                ids[j],
                masks.slice(i * words, (i + 1) * words),
                holds[i]
              )
          })
          return
        }
        layer = {
          data: takeRows(data, kept, d),
          ids,
          masks: takeRows(masks, kept, words),
          held: kept.map((i) => holds[i]),
        }
      }
      layer.ids.forEach((list, i) => {
        report(list, layer.data.subarray(i * d, (i + 1) * d))
      })
    }
    /** Some of the alternatives of a part. */
    function some(part: Part, kept: number[], words: number): Part {
      const data = takeRows(part.data, kept, d)
      return {
        slots: part.slots,
        ids: kept.map((i) => part.ids[i]),
        data,
        ...(part.masks && { masks: takeRows(part.masks, kept, words) }),
        ...(part.counted && { counted: kept.map((i) => part.counted![i]) }),
        ...rangeOf(data, d),
      }
    }
    /**
     * Divides a plan until its stats have ranges narrow enough for good bounds.
     */
    function divide(
      plan: Plan,
      parts: readonly Part[],
      words: number,
      mask: Int32Array | undefined,
      limits: ReadonlyMap<string, number>
    ) {
      if (goal.beam !== undefined || !goal.linear || !d) {
        run(plan, parts, words, mask, limits)
        return
      }
      if (!hopeful(plan.bound)) return
      const { slice } = plan
      claim(plan.claims)
      if (slice) {
        const [first, ...rest] = parts
        const kept = first.ids.flatMap((_, i) =>
          i % slice.of === slice.from ? i : []
        )
        parts = [some(first, kept, words), ...rest]
      }
      const scales = Float64Array.from({ length: d }, (_, k) => {
        const width = Math.max(...parts.map(({ lo, hi }) => hi[k] - lo[k]))
        return width ? 1 / width : 0
      })
      const go = (parts: readonly Part[]) => {
        const builds = parts.reduce((x, { ids }) => x * ids.length, 1)
        const root = rootBound(parts, 1)
        if (!hopeful(root.bound)) return
        // the box is still that of these parts
        if (goal.cover?.(boxLo, boxHi)) return
        // a bound of a wide box may be a number only
        const { slopes } = root
        const weights = slopes?.some((x) => x > 0) ? slopes : scales
        let widest = 0
        let at = { s: 0, k: -1 }
        if (builds > (goal.cover ? 1 : FEW))
          parts.forEach(({ lo, hi }, s) => {
            for (let k = 0; k < d; k++) {
              const width = (hi[k] - lo[k]) * weights[k]
              if (width > widest) {
                widest = width
                at = { s, k }
              }
            }
          })
        if (at.k < 0) {
          run(
            { claims: plan.claims, sets: plan.sets, ...root },
            parts,
            words,
            mask,
            limits
          )
          claim(plan.claims)
          return
        }
        const { s, k } = at
        const { lo, hi, data, ids } = parts[s]
        const middle = (lo[k] + hi[k]) / 2
        const halves: number[][] = [[], []]
        for (let i = 0; i < ids.length; i++)
          halves[data[i * d + k] > middle ? 0 : 1].push(i)
        if (dirs[k] === -1) halves.reverse()
        for (const half of halves)
          go(parts.map((part, i) => (i === s ? some(part, half, words) : part)))
      }
      go(parts)
    }
    /** The plan, in several pieces if it has very many builds. */
    function pieces(plan: Plan, parts: readonly Part[]): Plan[] {
      const builds = parts.reduce((x, { ids }) => x * ids.length, 1)
      const of = Math.min(parts[0].ids.length, PIECES)
      if (goal.beam !== undefined || builds < LARGE || of < 2) return [plan]
      return Array.from({ length: of }, (_, from) => ({
        ...plan,
        slice: { from, of },
      }))
    }
    function best(plans: Plan[]) {
      plans.sort((a, b) => b.bound - a.bound)
      if (goal.beam !== undefined)
        plans.length = Math.min(plans.length, goal.beamPlans ?? BEAM_PLANS)
      return plans
    }
    return {
      d,
      dirs,
      pools,
      readCounts,
      claim,
      rootBound,
      hopeful,
      run: divide,
      pieces,
      best,
    }
  }

  /** Ranges of the sums over parts s, s + 1, ... of a build. */
  function suffixes(parts: readonly Box[], d: number) {
    const restLo = [new Float64Array(d)]
    const restHi = [new Float64Array(d)]
    for (let s = parts.length - 1; s >= 0; s--) {
      restLo.unshift(restLo[0].map((x, k) => x + parts[s].lo[k]))
      restHi.unshift(restHi[0].map((x, k) => x + parts[s].hi[k]))
    }
    return { restLo, restHi }
  }
  function rangeOf(data: Float64Array, d: number) {
    const lo = new Float64Array(d).fill(Number.POSITIVE_INFINITY)
    const hi = new Float64Array(d).fill(Number.NEGATIVE_INFINITY)
    for (let i = 0; i < data.length; i += d)
      for (let k = 0; k < d; k++) {
        if (data[i + k] < lo[k]) lo[k] = data[i + k]
        if (data[i + k] > hi[k]) hi[k] = data[i + k]
      }
    return { lo, hi }
  }

  /**
   * A member without set rules: any artifacts go together, slot by slot. A
   * plan claims up to two bonuses and the slots that provide them; its builds
   * are valued with exactly these bonuses. A build with more bonuses also
   * belongs to the plan claiming them, where it is worth no less, so nothing is
   * lost. Only where more pieces may lower a target (`strict` sets) must the
   * count match the claim.
   */
  function exploreFree(
    m: number,
    banned: ReadonlySet<string>,
    goal: BuildGoal
  ): BuildPlans {
    const { d, dirs, pools, readCounts, claim, rootBound, ...search } = setup(
      m,
      banned,
      goal
    )
    const strict = new Set(
      readCounts.flatMap(({ set, input }) =>
        goal.directions[input] === 1 ? [] : [set]
      )
    )
    const strictName = (set: string) => (strict.has(set) ? set : '')
    const partCache = new Map<string, Part>()
    /** The artifacts worth using in a slot, of one set or of any. */
    function partOf(slot: number, set: string | undefined): Part {
      const key = `${slot}|${set ?? ''}`
      let part = partCache.get(key)
      if (part) return part
      const pool =
        set === undefined
          ? pools[slot]
          : pools[slot].filter((item) => item.set === set)
      const data = new Float64Array(pool.flatMap(({ row }) => row))
      const names = [...new Set(pool.map((item) => strictName(item.set)))]
      const kept = paretoRows({
        data,
        size: pool.length,
        d,
        directions: dirs,
        group: pool.map((item) => names.indexOf(strictName(item.set))),
      })
      const rows = takeRows(data, kept, d)
      part = {
        slots: [slot],
        ids: kept.map((i) => [pool[i].id]),
        counted: kept.map((i) => strictName(pool[i].set)),
        data: rows,
        ...rangeOf(rows, d),
      }
      partCache.set(key, part)
      return part
    }
    const partsOf = (sets: Plan['sets']) =>
      sets
        .map((set, slot) => partOf(slot, set))
        .sort((a, b) => a.ids.length - b.ids.length)
    function plans() {
      const plans: Plan[] = []
      const add = (claims: Claim[]) => {
        if (!claim(claims)) return
        for (const sets of claimedSlots(claims)) {
          const parts = partsOf(sets)
          if (!parts[0].ids.length) continue
          const root = rootBound(parts)
          if (search.hopeful(root.bound))
            plans.push(...search.pieces({ claims, sets, ...root }, parts))
        }
      }
      const claims = readCounts.flatMap(({ set, input }) =>
        thresholds.map((pieces) => ({ set, input, pieces }))
      )
      add([])
      claims.forEach((a, i) => {
        add([a])
        for (const b of claims.slice(i + 1))
          if (a.set !== b.set && a.pieces + b.pieces <= SLOTS) add([a, b])
      })
      return search.best(plans)
    }
    return {
      plans,
      run(plan) {
        const limits = new Map(
          [...strict].map((set) => [
            set,
            levelOf(plan.claims.find((c) => c.set === set)?.pieces ?? 0),
          ])
        )
        search.run(plan, partsOf(plan.sets), 0, undefined, limits)
      },
    }
  }

  /**
   * A member with set rules. A build is a split of the slots into groups, each
   * holding all the pieces of one set, and no set has two groups. The rules
   * and the bonuses depend only on the sizes of the groups and on the sets that
   * give a bonus. A plan names the set of each group with a bonus and of each
   * group of `NAMED` pieces or more, and fills such a group slot by slot. The
   * other groups may be of any set that is not used yet.
   */
  function exploreGroups(
    m: number,
    banned: ReadonlySet<string>,
    goal: BuildGoal
  ): BuildPlans {
    const { rules, sets } = members[m]
    const { d, dirs, pools, readCounts, claim, rootBound, ...search } = setup(
      m,
      banned,
      goal
    )
    const inputOf = new Map(readCounts.map(({ set, input }) => [set, input]))
    const hasBonus = (set: string, pieces: number) =>
      inputOf.has(set) && levelOf(pieces) > 0
    const words = Math.ceil(sets.length / 32)
    const maskOf = new Map(
      sets.map((set, i) => {
        const mask = new Int32Array(words)
        mask[i >> 5] = 1 << (i & 31)
        return [set, mask]
      })
    )
    const bySet = new Map(
      sets.map((set) => [
        set,
        pools.map((pool) => pool.filter((item) => item.set === set)),
      ])
    )
    /** The best ways to fill at most two slots from one set. */
    function fill(set: string, slots: readonly number[]) {
      let rows: { ids: string[]; row: number[] }[] = [
        { ids: [], row: new Array<number>(d).fill(0) },
      ]
      for (const slot of slots) {
        const items = bySet.get(set)![slot]
        const all = rows.flatMap(({ ids, row }) =>
          items.map((item) => ({
            ids: [...ids, item.id],
            row: row.map((x, k) => x + item.row[k]),
          }))
        )
        rows = paretoRows({
          data: new Float64Array(all.flatMap(({ row }) => row)),
          size: all.length,
          d,
          directions: dirs,
        }).map((i) => all[i])
      }
      return rows.map((row) => ({ ...row, set }))
    }
    const partCache = new Map<string, Part>()
    function cached(key: string, create: () => Part) {
      let part = partCache.get(key)
      if (!part) {
        part = create()
        partCache.set(key, part)
      }
      return part
    }
    /** One slot of a group whose set is named. */
    const slotOf = (set: string, slot: number) =>
      cached(`${set}|${slot}`, () => {
        const rows = fill(set, [slot])
        const data = new Float64Array(rows.flatMap(({ row }) => row))
        return {
          slots: [slot],
          ids: rows.map(({ ids }) => ids),
          data,
          ...rangeOf(data, d),
        }
      })
    /**
     * A group of any set that gives no bonus, when a build has `count` such
     * groups. The others rule out at most `count - 1` sets.
     */
    const groupOf = (slots: readonly number[], count: number) =>
      cached(`${count}|${slots.join()}`, () => {
        const rows = sets.flatMap((set) =>
          rules.allowed(set).has(slots.length) && !hasBonus(set, slots.length)
            ? fill(set, slots)
            : []
        )
        const data = new Float64Array(rows.flatMap(({ row }) => row))
        const masks = new Int32Array(
          rows.flatMap(({ set }) => [...maskOf.get(set)!])
        )
        const kept = paretoRows({
          data,
          size: rows.length,
          d,
          directions: dirs,
          exclusive: { masks, words, witnesses: count },
        })
        const taken = takeRows(data, kept, d)
        return {
          slots,
          ids: kept.map((i) => rows[i].ids),
          data: taken,
          masks: takeRows(masks, kept, words),
          ...rangeOf(taken, d),
        }
      })
    // named sets rule out more sets for the other groups
    const partsOf = (split: number, named: Plan['sets']) =>
      SPLITS[split]
        .flatMap((slots, g) => {
          const set = named[g]
          return set === undefined
            ? [groupOf(slots, named.length)]
            : slots.map((slot) => slotOf(set, slot))
        })
        .sort((a, b) => a.ids.length - b.ids.length)
    function plans() {
      const plans: Plan[] = []
      SPLITS.forEach((groups, split) => {
        const singles = groups.filter((slots) => slots.length === 1).length
        if (!rules.rainbow.has(singles)) return
        let choices: (string | undefined)[][] = [[]]
        for (const { length } of groups)
          choices = choices.flatMap((named) => [
            ...(length < NAMED ? [[...named, undefined]] : []),
            ...sets
              .filter(
                (set) =>
                  rules.allowed(set).has(length) &&
                  (length >= NAMED || hasBonus(set, length)) &&
                  !named.includes(set)
              )
              .map((set) => [...named, set]),
          ])
        for (const named of choices) {
          const claims = named.flatMap((set, g) =>
            set !== undefined && hasBonus(set, groups[g].length)
              ? [{ set, input: inputOf.get(set)!, pieces: groups[g].length }]
              : []
          )
          if (!claim(claims)) continue
          const parts = partsOf(split, named)
          if (!parts[0].ids.length) continue
          const root = rootBound(parts)
          if (search.hopeful(root.bound))
            plans.push(
              ...search.pieces({ claims, split, sets: named, ...root }, parts)
            )
        }
      })
      return search.best(plans)
    }
    return {
      plans,
      run(plan) {
        const mask = new Int32Array(words)
        if (plan.sets.includes(undefined))
          for (const set of plan.sets)
            if (set !== undefined)
              maskOf.get(set)!.forEach((x, w) => {
                mask[w] |= x
              })
        const parts = partsOf(plan.split!, plan.sets)
        search.run(plan, parts, words, mask, new Map())
      },
    }
  }

  return function explore(
    m: number,
    banned: ReadonlySet<string>,
    goal: BuildGoal
  ): BuildPlans {
    return members[m].ruled
      ? exploreGroups(m, banned, goal)
      : exploreFree(m, banned, goal)
  }
}

/** Every choice of slots for the claimed pieces: the set by slot, if any. */
function claimedSlots(claims: readonly Claim[]): (string | undefined)[][] {
  let choices: (string | undefined)[][] = [new Array(SLOTS).fill(undefined)]
  for (const { set, pieces } of claims) {
    // slots in ascending order, so that no choice appears twice
    let partial = choices.map((sets) => ({ sets, from: 0 }))
    for (let n = 0; n < pieces; n++)
      partial = partial.flatMap(({ sets, from }) =>
        sets.flatMap((other, slot) =>
          slot < from || other !== undefined
            ? []
            : [
                {
                  sets: sets.map((x, i) => (i === slot ? set : x)),
                  from: slot + 1,
                },
              ]
        )
      )
    choices = partial.map(({ sets }) => sets)
  }
  return choices
}

/** The given rows of a table with d columns. */
function takeRows<T extends Float64Array | Int32Array>(
  data: T,
  kept: readonly number[],
  d: number
): T {
  const result = data.slice(0, kept.length * d) as T
  kept.forEach((i, j) => {
    for (let k = 0; k < d; k++) result[j * d + k] = data[i * d + k]
  })
  return result
}
