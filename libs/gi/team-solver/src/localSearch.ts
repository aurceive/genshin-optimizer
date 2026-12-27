/**
 * Local search for a good starting record: coordinate descent with exact
 * member steps, plus "kick and repair" — one member takes its best build while
 * ignoring the others' artifacts, members that lost pieces rebuild, then
 * descent. It only proposes teams; the caller verifies them.
 */

import { createBuildSearch } from './memberBuilds.js'
import type { TeamModel } from './model.js'
import type { Team } from './problem.js'

/** A starting team; members without a usable build are undefined. */
export type StartAssignment = (string[] | undefined)[]

export type LocalScore = { deficit: number; objective: number }

/** Is `a` above `b` by more than rounding noise, whatever the signs? */
const above = (a: number, b: number) =>
  a > b &&
  (!Number.isFinite(a - b) ||
    a - b > 1e-12 * Math.max(Math.abs(a), Math.abs(b)))

/** Lexicographic: smaller constraint deficit first, then larger objective. */
export function better(a: LocalScore, b: LocalScore | undefined) {
  if (!b) return true
  if (above(b.deficit, a.deficit)) return true
  if (above(a.deficit, b.deficit)) return false
  return above(a.objective, b.objective)
}

const SLOTS = 5
/** Partial builds and plans that a step goes on with if the exact one is late. */
const BEAM = 8
const BEAM_PLANS = 10

/**
 * canComplete(counts, r): can a partial build with these set counts take r
 * more pieces (of the `present` sets) and satisfy the set rules? Exact over
 * counts, ignoring which slot offers which set, so it only rejects prefixes
 * that no completion can save. Memoized.
 */
function completer(
  rules: {
    allowed: (set: string) => ReadonlySet<number>
    rainbow: ReadonlySet<number>
  },
  present: readonly string[]
) {
  const memo = new Map<string, boolean>()
  const partitions = (r: number, max = r): number[][] =>
    r === 0
      ? [[]]
      : Array.from(
          { length: Math.min(r, max) },
          (_, i) => Math.min(r, max) - i
        ).flatMap((p) => partitions(r - p, p).map((q) => [p, ...q]))
  return function canComplete(counts: ReadonlyMap<string, number>, r: number) {
    const entries = [...counts]
      .filter(([, c]) => c > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1))
    const key = `${entries.map(([s, c]) => `${s}:${c}`).join(',')}|${r}`
    const hit = memo.get(key)
    if (hit !== undefined) return hit
    const used = new Set(entries.map(([s]) => s))
    const fresh = present.filter((s) => !used.has(s))
    const add = new Array<number>(entries.length).fill(0)
    // pieces beyond the existing sets go to distinct fresh sets
    const tryFresh = (rest: number) => {
      for (const parts of partitions(rest)) {
        const taken = new Set<string>()
        const assign = (j: number): boolean => {
          if (j === parts.length) {
            const finals = entries.map(([, c], i) => c + add[i])
            if (!entries.every(([s], i) => rules.allowed(s).has(finals[i])))
              return false
            const singles =
              finals.filter((c) => c === 1).length +
              parts.filter((c) => c === 1).length
            return rules.rainbow.has(singles)
          }
          for (const s of fresh)
            if (!taken.has(s) && rules.allowed(s).has(parts[j])) {
              taken.add(s)
              if (assign(j + 1)) return true
              taken.delete(s)
              if (parts[j] === 1) break // all singles are alike once one fails
            }
          return false
        }
        if (assign(0)) return true
      }
      return false
    }
    let ok = false
    const dist = (i: number, rest: number) => {
      if (ok) return
      if (i === entries.length) {
        if (tryFresh(rest)) ok = true
        return
      }
      for (let k = 0; k <= rest; k++) {
        add[i] = k
        dist(i + 1, rest - k)
      }
      add[i] = 0
    }
    dist(0, r)
    memo.set(key, ok)
    return ok
  }
}

export function createLocalSearch(model: TeamModel) {
  const { pools, contribution, minima, inputCount } = model
  const members = pools.length
  const scale = minima.map((m) => Math.max(1, Math.abs(m)))

  function score(out: ArrayLike<number>): LocalScore {
    let deficit = 0
    for (let k = 0; k < minima.length; k++) {
      const gap = minima[k] - out[k + 1]
      if (gap > 0 || Number.isNaN(gap))
        deficit += Number.isNaN(gap) ? 1e300 : gap / scale[k]
    }
    const objective = out[0]
    return {
      deficit,
      objective: Number.isNaN(objective) ? Number.NEGATIVE_INFINITY : objective,
    }
  }

  function inputs(assign: StartAssignment, skip?: number) {
    const v = new Float64Array(inputCount)
    assign.forEach((ids, mi) => {
      if (mi === skip || !ids) return
      ids.forEach((id, slot) => {
        const c = contribution(mi, slot, id)
        for (let k = 0; k < inputCount; k++) v[k] += c[k]
      })
    })
    return v
  }

  function memberValid(assign: StartAssignment, mi: number) {
    const ids = assign[mi]
    return !!ids && model.setsAllowed(mi, ids.map(model.set))
  }

  /** Score of a team; teams breaking a set rule or sharing items score worst. */
  function evaluateTeam(assign: Team): LocalScore {
    const seen = new Set<string>()
    for (const ids of assign)
      for (const id of ids) {
        if (seen.has(id))
          return {
            deficit: Number.POSITIVE_INFINITY,
            objective: Number.NEGATIVE_INFINITY,
          }
        seen.add(id)
      }
    for (let mi = 0; mi < members; mi++)
      if (!memberValid(assign, mi))
        return {
          deficit: Number.POSITIVE_INFINITY,
          objective: Number.NEGATIVE_INFINITY,
        }
    return score(model.evaluate(inputs(assign)))
  }

  // Within-slot dominance (k = 1, aware of the artifacts others hold): `a` may
  // be dropped while one of its dominators is free, since swapping that one in
  // keeps the set counts and cannot lower any target.
  const dominatorCache = new Map<string, Map<string, string[]>>()
  function dominatorsOf(mi: number, slot: number) {
    const key = `${mi}|${slot}`
    let map = dominatorCache.get(key)
    if (map) return map
    map = new Map()
    const { directions, group } = model
    const relevant: number[] = []
    directions.forEach((d, k) => {
      if (d !== 0) relevant.push(k)
    })
    const entries = pools[mi][slot].map((id) => {
      const v = contribution(mi, slot, id)
      let s = 0
      for (const k of relevant)
        if (directions[k] !== 2) s += directions[k] * v[k]
      return { id, v, s, g: group(mi, id) }
    })
    // a dominator scores at least as high: strongest first, ties by ID
    entries.sort((a, b) => b.s - a.s || (a.id < b.id ? -1 : 1))
    const dominates = (b: Float64Array, a: Float64Array) =>
      relevant.every((k) => {
        const d = directions[k]
        return d === 1 ? b[k] >= a[k] : d === -1 ? b[k] <= a[k] : b[k] === a[k]
      })
    entries.forEach((a, i) => {
      const list: string[] = []
      for (let j = 0; j < i; j++)
        if (entries[j].g === a.g && dominates(entries[j].v, a.v))
          list.push(entries[j].id)
      map!.set(a.id, list)
    })
    dominatorCache.set(key, map)
    return map
  }

  /**
   * Exact best build of member `mi` with the others fixed, avoiding `exclude`.
   * Branch and bound over slots. The bound encloses the targets over the box
   * of the remaining slots' contributions, with every set count split into
   * the classes 0-1, 2-3 and 4-5 that the remaining slots can still reach
   * (set bonuses switch at 2 and 4). `hint` orders candidates. Returns
   * undefined when no allowed build exists.
   */
  function memberBest(
    assign: StartAssignment,
    mi: number,
    exclude: ReadonlySet<string>,
    stats?: { nodes: number },
    shouldStop?: () => boolean,
    progress?: (message: string) => void
  ): { ids: string[]; score: LocalScore } | undefined {
    const base = inputs(assign, mi)
    const hint = assign[mi] ?? []
    // slots with few candidates first: wide slots are then entered less often
    const doms = pools[mi].map((pool, slot) => {
      const dominators = dominatorsOf(mi, slot)
      const list = pool
        .filter(
          (id) =>
            !exclude.has(id) &&
            !(dominators.get(id) ?? []).some((d) => !exclude.has(d))
        )
        .map((id) => ({
          id,
          c: contribution(mi, slot, id),
          set: model.set(id),
          q: { deficit: 0, objective: 0 },
        }))
      return { slot, list }
    })
    if (doms.some((d) => !d.list.length)) return undefined
    doms.sort((a, b) => a.list.length - b.list.length || a.slot - b.slot)
    // order each slot by the objective with the hint in the other slots
    const v = new Float64Array(base)
    for (const { slot, list } of doms) {
      v.set(base)
      hint.forEach((id, s) => {
        if (s === slot || !id) return
        const c = contribution(mi, s, id)
        for (let k = 0; k < inputCount; k++) v[k] += c[k]
      })
      for (const a of list) {
        for (let k = 0; k < inputCount; k++) v[k] += a.c[k]
        a.q = score(model.evaluate(v))
        for (let k = 0; k < inputCount; k++) v[k] -= a.c[k]
      }
      list.sort((a, b) =>
        a.q.deficit !== b.q.deficit
          ? a.q.deficit - b.q.deficit
          : a.q.objective === b.q.objective
            ? 0
            : b.q.objective - a.q.objective
      )
    }
    const counts = model.countInputs(mi)
    const isCount = new Set(counts.map(({ input }) => input))
    // suffix boxes of the remaining slots (set counts handled by classes)
    const sufLo = Array.from(
      { length: SLOTS + 1 },
      () => new Float64Array(inputCount)
    )
    const sufHi = Array.from(
      { length: SLOTS + 1 },
      () => new Float64Array(inputCount)
    )
    for (let s = SLOTS - 1; s >= 0; s--)
      for (let k = 0; k < inputCount; k++) {
        let lo = Number.POSITIVE_INFINITY
        let hi = Number.NEGATIVE_INFINITY
        for (const a of doms[s].list) {
          if (a.c[k] < lo) lo = a.c[k]
          if (a.c[k] > hi) hi = a.c[k]
        }
        sufLo[s][k] = sufLo[s + 1][k] + lo
        sufHi[s][k] = sufHi[s + 1][k] + hi
      }
    const restSets = doms.map((d) => new Set(d.list.map((a) => a.set)))
    const canComplete = completer(model.setRules(mi), [
      ...new Set(doms.flatMap((d) => d.list.map((a) => a.set))),
    ])
    const chosen: string[] = []
    const setCounts = new Map<string, number>()
    let best: LocalScore | undefined
    let bestIds: string[] | undefined
    const pick: string[] = []
    // a usable current build is the record to beat, so prunes from the start
    if (
      hint.length === SLOTS &&
      memberValid(assign, mi) &&
      !hint.some((id) => exclude.has(id))
    ) {
      best = score(model.evaluate(inputs(assign)))
      bestIds = [...hint]
    }
    const cur = new Float64Array(base)
    const lo = new Float64Array(inputCount)
    const hi = new Float64Array(inputCount)
    // point bound: every stat of this member has a known direction
    const { directions } = model
    const point =
      model.thresholdCounts &&
      model.pools[mi].every((pool, slot) =>
        pool.every((id) => {
          const c = contribution(mi, slot, id)
          for (let k = 0; k < inputCount; k++)
            if (c[k] !== 0 && !isCount.has(k) && directions[k] === 2)
              return false
          return true
        })
      )
    const pt = new Float64Array(inputCount)
    const CLASSES = [
      [0, 1],
      [2, 3],
      [4, 5],
    ] as const
    /** Can some completion from slot `s` beat the best? */
    function hopeful(s: number, sets: readonly ReadonlySet<string>[]) {
      if (!best) return true
      for (let k = 0; k < inputCount; k++)
        if (!isCount.has(k)) {
          lo[k] = cur[k] + sufLo[s][k]
          hi[k] = cur[k] + sufHi[s][k]
          if (point)
            pt[k] =
              directions[k] === 1
                ? hi[k]
                : directions[k] === -1
                  ? lo[k]
                  : cur[k]
        }
      // reachable classes of each set count, with their slot cost
      const options = counts.map(({ input, set, allowed }) => {
        const c = cur[input] - base[input]
        let avail = 0
        for (let slot = s; slot < SLOTS; slot++)
          if (sets[slot].has(set)) avail++
        const list: { lo: number; hi: number; cost: number }[] = []
        for (const [a, b] of CLASSES) {
          const from = Math.max(a, c)
          const to = Math.min(b, c + avail)
          if (from > to) continue
          let ok = false
          for (let n = from; n <= to; n++) if (allowed.has(n)) ok = true
          if (ok)
            list.push({
              lo: base[input] + from,
              hi: base[input] + to,
              cost: from - c,
            })
        }
        return list
      })
      const budget = SLOTS - s
      let found = false
      const target = best
      const rec = (j: number, left: number) => {
        if (found) return
        if (j === counts.length) {
          let out: ArrayLike<number>
          let up: (r: number) => number
          if (point) {
            out = model.evaluate(pt)
            up = (r) => out[r]
          } else {
            out = model.intervals(lo, hi)
            up = (r) => out[2 * r + 1]
          }
          let deficit = 0
          for (let k = 0; k < minima.length; k++) {
            const gap = minima[k] - up(k + 1)
            if (gap > 0) deficit += gap / scale[k]
          }
          // up(0) may be NaN (unknown): keep such prefixes
          const objective = up(0)
          if (
            better(
              {
                deficit,
                objective: Number.isNaN(objective)
                  ? Number.POSITIVE_INFINITY
                  : objective,
              },
              target
            )
          )
            found = true
          return
        }
        const k = counts[j].input
        for (const o of options[j])
          if (o.cost <= left) {
            lo[k] = o.lo
            hi[k] = o.hi
            pt[k] = o.lo
            rec(j + 1, left - o.cost)
          }
      }
      rec(0, budget)
      return found
    }
    let nodes = 0
    let stopped = false
    function rec(s: number) {
      if (stopped) return
      nodes++
      if (stats) stats.nodes++
      if (progress && nodes % 20000 === 0)
        progress(`  ${nodes} nodes, depth ${s}, best ${best?.objective}`)
      if (shouldStop && nodes % 16 === 0 && shouldStop()) {
        stopped = true
        return
      }
      if (s === SLOTS) {
        if (!model.setsAllowed(mi, chosen)) return
        const sc = score(model.evaluate(cur))
        if (better(sc, best)) {
          best = sc
          bestIds = [...pick]
        }
        return
      }
      if (s > 0 && !canComplete(setCounts, SLOTS - s)) return
      if (!hopeful(s, restSets)) return
      for (const a of doms[s].list) {
        pick[doms[s].slot] = a.id
        chosen[s] = a.set
        setCounts.set(a.set, (setCounts.get(a.set) ?? 0) + 1)
        for (let k = 0; k < inputCount; k++) cur[k] += a.c[k]
        rec(s + 1)
        for (let k = 0; k < inputCount; k++) cur[k] -= a.c[k]
        setCounts.set(a.set, setCounts.get(a.set)! - 1)
      }
      chosen.length = s
    }
    rec(0)
    return bestIds && best ? { ids: bestIds, score: best } : undefined
  }

  /** Whether `memberGood` supports the model. */
  const isQuick = !minima.length && model.thresholdCounts
  let explore: ReturnType<typeof createBuildSearch> | undefined
  const contributes = pools.map((slots, mi) => {
    const read = new Set<number>()
    slots.forEach((pool, slot) => {
      for (const id of pool)
        contribution(mi, slot, id).forEach((x, k) => {
          if (x && model.directions[k] !== 0) read.add(k)
        })
    })
    return [...read]
  })
  /**
   * A good build of the member with the others fixed, better than its own; goes
   * on with the most promising partial builds only, where the exact step would
   * hardly leave the first of all branches in the same time.
   */
  function memberGood(
    assign: StartAssignment,
    mi: number,
    exclude: ReadonlySet<string>
  ): { ids: string[]; score: LocalScore } | undefined {
    explore ??= createBuildSearch(model, [2, 4])
    const base = inputs(assign, mi)
    const lo = new Float64Array(inputCount)
    const hi = new Float64Array(inputCount)
    let top = Number.NEGATIVE_INFINITY
    let best: string[] | undefined
    const hint = assign[mi]
    if (
      hint &&
      memberValid(assign, mi) &&
      !hint.some((id) => exclude.has(id))
    ) {
      best = [...hint]
      top = model.evaluate(inputs(assign))[0]
    }
    const upper = (a: Float64Array, b: Float64Array) => {
      let isPoint = true
      for (let k = 0; k < inputCount; k++) {
        lo[k] = base[k] + a[k]
        hi[k] = base[k] + b[k]
        if (a[k] !== b[k]) isPoint = false
      }
      return isPoint ? model.evaluate(lo)[0] : model.intervals(lo, hi)[1]
    }
    const { plans, run } = explore(mi, exclude, {
      directions: model.directions,
      inputs: contributes[mi],
      upper,
      threshold: () => top,
      found: (ids, own) => {
        const value = upper(own, own)
        if (!(value > top)) return
        top = value
        best = ids
      },
      beam: BEAM,
      beamPlans: BEAM_PLANS,
    })
    for (const plan of plans()) run(plan)
    return best && { ids: best, score: { deficit: 0, objective: top } }
  }

  const othersUsed = (assign: StartAssignment, mi: number) =>
    new Set(assign.flatMap((ids, j) => (j === mi || !ids ? [] : ids)))

  /**
   * Make a start valid: members without a build, whose build breaks a set rule
   * or holds an artifact of a member before them rebuild. When a member finds
   * no build because the others hold its scarce pieces, it goes first and the
   * rest rebuild around it.
   */
  function repair(start: StartAssignment, opts: StepOptions): Team | undefined {
    const initial = start.map((ids, mi) =>
      memberValid(start, mi) ? [...ids!] : undefined
    )
    const all = initial.map((_, mi) => mi)
    let order = [
      ...all.filter((mi) => initial[mi]),
      ...all.filter((mi) => !initial[mi]),
    ]
    const promoted = new Set<number>()
    for (;;) {
      const assign: StartAssignment = [...initial]
      const used = new Set<string>()
      let failed: number | undefined
      for (const mi of order) {
        if (!assign[mi] || assign[mi]!.some((id) => used.has(id))) {
          assign[mi] = undefined
          const r = step(assign, mi, used, opts, 'build')
          if (!r) {
            failed = mi
            break
          }
          assign[mi] = r.ids
        }
        for (const id of assign[mi]!) used.add(id)
      }
      if (failed === undefined) return assign as Team
      // promoted twice: members compete for the same scarce pieces
      if (promoted.has(failed) || order[0] === failed) return undefined
      promoted.add(failed)
      order = [failed, ...order.filter((mi) => mi !== failed)]
    }
  }

  const completers = new Map<number, ReturnType<typeof completer>>()
  /**
   * A random valid team: for each member in random order, uniformly drawn free
   * artifacts slot by slot, skipping draws that no completion can bring within
   * the set rules. Members that find nothing stay undefined for `run` to build.
   */
  function randomStart(random: () => number): StartAssignment {
    const shuffled = <T>(items: readonly T[]) => {
      const list = [...items]
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1))
        ;[list[i], list[j]] = [list[j], list[i]]
      }
      return list
    }
    const assign: StartAssignment = pools.map(() => undefined)
    const used = new Set<string>()
    for (const mi of shuffled(pools.map((_, i) => i))) {
      let canComplete = completers.get(mi)
      if (!canComplete) {
        canComplete = completer(model.setRules(mi), [
          ...new Set(pools[mi].flatMap((pool) => pool.map(model.set))),
        ])
        completers.set(mi, canComplete)
      }
      for (let attempt = 0; attempt < 50 && !assign[mi]; attempt++) {
        const ids: string[] = []
        const counts = new Map<string, number>()
        for (const [done, slot] of shuffled([0, 1, 2, 3, 4]).entries()) {
          const id = shuffled(pools[mi][slot]).find((candidate) => {
            if (used.has(candidate)) return false
            const set = model.set(candidate)
            counts.set(set, (counts.get(set) ?? 0) + 1)
            if (canComplete!(counts, SLOTS - done - 1)) return true
            counts.set(set, counts.get(set)! - 1)
            return false
          })
          if (id === undefined) break
          ids[slot] = id
        }
        if (
          ids.filter((id) => id !== undefined).length === SLOTS &&
          model.setsAllowed(mi, ids.map(model.set))
        )
          assign[mi] = ids
      }
      for (const id of assign[mi] ?? []) used.add(id)
    }
    return assign
  }

  type StepOptions = {
    yieldNow?: () => Promise<boolean>
    /** Time for a member step, which then ends with its best build so far. */
    stepMs?: number
    stats?: { nodes: number }
    log?: (message: string) => void
  }
  const steps = new Map<string, { ids: string[]; score: LocalScore }>()
  function step(
    assign: StartAssignment,
    mi: number,
    exclude: ReadonlySet<string>,
    opts: StepOptions,
    kind: string
  ) {
    // different starts reach the same teams: an exact step depends only on the
    // others' builds and the excluded artifacts
    const key = `${mi}|${assign
      .map((ids, j) => (j === mi ? '' : (ids?.join() ?? '-')))
      .join('|')}|${[...exclude].sort().join()}`
    const known = steps.get(key)
    if (known) return known
    const started = performance.now()
    const stats = { nodes: 0 }
    let cut = false
    const { stepMs } = opts
    let r = memberBest(
      assign,
      mi,
      exclude,
      stats,
      stepMs === undefined
        ? undefined
        : () => {
            cut ||= performance.now() - started > stepMs
            return cut
          },
      opts.log
    )
    if (cut && isQuick) {
      const good = memberGood(assign, mi, exclude)
      if (good && (!r || better(good.score, r.score))) r = good
    }
    if (r && !cut) {
      if (steps.size >= 4096) steps.clear()
      steps.set(key, r)
    }
    if (opts.stats) opts.stats.nodes += stats.nodes
    opts.log?.(
      `${kind} member ${mi}: ${stats.nodes} nodes, ${Math.round(performance.now() - started)} ms, ${r ? r.score.objective : 'none'}`
    )
    return r
  }

  /** Coordinate descent with exact member steps from a valid team. */
  async function descend(start: Team, opts: StepOptions = {}) {
    const assign = start.map((ids) => [...ids])
    let value = evaluateTeam(assign)
    for (let round = 0; round < 50; round++) {
      let improved = false
      for (let mi = 0; mi < members; mi++) {
        if (opts.yieldNow && (await opts.yieldNow())) return { assign, value }
        const r = step(assign, mi, othersUsed(assign, mi), opts, 'descent')
        if (!r) continue
        const next = assign.map((ids, j) => (j === mi ? r.ids : ids))
        const s = evaluateTeam(next)
        if (better(s, value)) {
          assign[mi] = r.ids
          value = s
          improved = true
        }
      }
      if (!improved) break
    }
    return { assign, value }
  }

  /**
   * Descent, then kick-and-repair passes until no kick improves the record.
   * `onRecord` sees every improvement; `yieldNow` lets the caller pause or
   * stop (return true) between member steps.
   */
  async function run(
    start: StartAssignment,
    opts: StepOptions & {
      onRecord?: (assign: Team, value: LocalScore) => void
      maxPasses?: number
    } = {}
  ) {
    opts.log?.(
      `start: ${start.map((ids, mi) => (ids ? (memberValid(start, mi) ? 'ok' : 'invalid') : 'missing')).join(' ')}`
    )
    const repaired = repair(start, opts)
    if (!repaired) return undefined
    let { assign: best, value } = await descend(repaired, opts)
    opts.onRecord?.(best, value)
    for (let pass = 0; pass < (opts.maxPasses ?? 3); pass++) {
      let improved = false
      for (let mi = 0; mi < members; mi++) {
        if (opts.yieldNow && (await opts.yieldNow()))
          return { assign: best, value }
        // member mi takes its best build ignoring the others' artifacts
        const kicked = step(best, mi, new Set(), opts, 'kick')
        if (!kicked) continue
        const taken = new Set(kicked.ids)
        if (!best.some((ids, j) => j !== mi && ids.some((id) => taken.has(id))))
          continue // nothing to repair: descent already saw this build
        let assign: Team | undefined = best.map((ids, j) =>
          j === mi ? kicked.ids : ids
        )
        // repair: members that lost artifacts rebuild around the kicked one
        for (let j = 0; j < members && assign; j++) {
          if (j === mi || !best[j].some((id) => taken.has(id))) continue
          const r: { ids: string[] } | undefined = step(
            assign,
            j,
            othersUsed(assign, j),
            opts,
            'repair'
          )
          assign = r
            ? assign.map((ids, k) => (k === j ? r.ids : ids))
            : undefined
        }
        if (!assign) continue
        const d = await descend(assign, opts)
        if (better(d.value, value)) {
          best = d.assign
          value = d.value
          improved = true
          opts.onRecord?.(best, value)
        }
      }
      if (!improved) break
    }
    return { assign: best, value }
  }

  return { evaluateTeam, memberBest, descend, randomStart, run, isQuick }
}
