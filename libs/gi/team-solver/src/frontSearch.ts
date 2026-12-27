import type { OptNode } from '@genshin-optimizer/gi/wr'
import { prod } from '@genshin-optimizer/gi/wr'
import {
  BOUND_TOLERANCE,
  compileAffineTargets,
  compileIntervalTargets,
  improvementThreshold,
} from './bounds.js'
import {
  type BuildPlans,
  createBuildSearch,
  type Plan,
} from './memberBuilds.js'
import { outputKey, splitMemberOutputs } from './memberOutputs.js'
import type { TeamModel } from './model.js'
import { createAnalysis, inputDirections } from './monotonicity.js'
import { paretoRows } from './pareto.js'
import type { Team } from './problem.js'
import { createSetStates, type SetChoice, type SetState } from './setStates.js'

/** A build and what the targets read of it. */
export type FrontPoint = { ids: string[]; out: Float64Array }
/** A binary tree over a front; `lo` and `hi` enclose the points below. */
type FrontTree = {
  lo: Float64Array
  hi: Float64Array
  point?: FrontPoint
  parts?: [FrontTree, FrontTree]
  /** Greatest share of these points in the bound of a `SetState`, if it has any. */
  share: number
}
/** Partial builds kept when only a good build is needed. */
const BEAM = 30
/** The same, and the parts to split, when only some good team is needed. */
const DRAFT_BEAM = 100
const DRAFT_STEPS = 200
/** The same for the most promising set bonuses, and how many of them. */
const STATE_DRAFT_STEPS = 50
const DRAFT_STATES = 4
/** How long a thread narrows states before others may take some of them. */
const NARROW_MS = 2000
/**
 * With this many outputs of all members or more, the search goes by set bonuses,
 * see `createSetStates`. With few outputs that takes longer than it saves.
 */
const MANY_OUTPUTS = 20
/** How far, relative to its bound, an unseen part is put behind others. */
const DELAY = 1e-10

/** Builds of a member collected before those that others beat are dropped. */
const FOUND_BUILDS = 50_000
/**
 * The largest front. Where targets may both rise and fall with a stat, builds
 * are hardly ever comparable, and all of them would fill the memory.
 */
const FRONT_LIMIT = 300_000

export type Range = { lo: Float64Array; hi: Float64Array }
/**
 * The search hands over control with a bound of all teams that are still open,
 * with undefined, or with work to share. It then goes on with what `next` is
 * given: the results of that work, from all threads that took a part of it.
 */
export type SearchSteps<T = void> = Generator<
  number | undefined | FrontWork,
  T,
  FrontResult[] | undefined
>
/** Every member's build, by its point on the front. */
type Combination = { value: number; points: FrontPoint[] }

/** What the search is busy with; how much is left after it is unknown. */
export type SearchStage = {
  stage: /** Whether each minimum can be reached. */
    | 'minima'
    /** Builds of a member for a first good team. */
    | 'draft'
    /** What teams reach at most, by the set bonuses of their members. */
    | 'states'
    /** What the builds of a member reach at most. */
    | 'ranges'
    /** All builds of a member that may be part of a better team. */
    | 'builds'
    /** Teams whose members want the same artifact. */
    | 'conflicts'
  member?: number
  /** Parts of this stage that are done, of all. */
  done?: number
  total?: number
}

export type FrontSearchOptions = {
  /** Objective of the best known team, if any; read again all the time. */
  record: () => number | undefined
  /** Called with every promising team; takes it if it is a new record. */
  onTeam: (team: Team) => void
  /** After how long to give the rest of a front away, as `FrontWork`. */
  shareAfterMs?: number
  /** Called often, before each part of a stage. */
  onStage?: (stage: SearchStage) => void
  log?: (message: string) => void
}

/** A part of the search that another thread can do, see `work`. */
export type FrontWork = BuildWork | StateWork
/** What came out of it: builds, or states if the work was about these. */
export type FrontResult = FrontPoint | SetState
/** A part of the search for one front. */
type BuildWork = {
  /** Only builds with the set bonuses of this state. */
  state?: SetState
  member: number
  banned: ReadonlySet<string>
  /** What the outputs of every member can be. */
  ranges: readonly Range[]
  beam?: number
  parts: Plan[]
}
/** Builds to start from with certain set bonuses, or what is left of these. */
type StateWork =
  | { states: 'reference'; parts: SetChoice[] }
  | { states: 'narrow'; parts: SetState[] }

/**
 * Exact search over whole builds instead of single artifacts.
 *
 * A member enters the targets only through a few numbers (see
 * `splitMemberOutputs`), so all its builds shrink to the *front*: those that
 * no other build of the member beats in every number. The best combination of
 * four fronts is found by branch and bound over boxes of front points.
 *
 * Fronts ignore that members share an inventory. If the best combination uses
 * an artifact twice, the search splits: one of the two members must do without
 * it, and its front is computed again. Every team is in one of the branches,
 * and a branch whose best combination does not beat the record is closed. When
 * none is left, the record is proven to be the best team.
 *
 * Fronts leave out builds that cannot beat the record, so a good record makes
 * them small. The same search therefore runs twice: first as a draft that goes
 * on with the most promising partial builds only, then exactly.
 *
 * Returns undefined for models it does not support; the search throws a
 * `RangeError` when a front grows too large to go on.
 */
export function createFrontSearch(
  model: TeamModel,
  manyOutputs = MANY_OUTPUTS
) {
  if (!model.thresholdCounts) return undefined
  const { directions, keys, memberOf } = model
  const memberCount = model.pools.length
  const keyIndex = new Map(keys.map((key, i) => [key, i]))

  // the box of everything that is reachable at all
  const boxLo = new Float64Array(keys.length)
  const boxHi = new Float64Array(keys.length)
  const contributes = model.pools.map(() => new Set<number>())
  model.pools.forEach((slots, m) =>
    slots.forEach((pool, slot) => {
      const vectors = pool.map((id) => model.contribution(m, slot, id))
      for (let k = 0; k < keys.length; k++) {
        let lo = Number.POSITIVE_INFINITY
        let hi = Number.NEGATIVE_INFINITY
        for (const vector of vectors) {
          if (vector[k] < lo) lo = vector[k]
          if (vector[k] > hi) hi = vector[k]
        }
        if (!vectors.length) continue
        if (lo || hi) contributes[m].add(k)
        boxLo[k] += lo
        boxHi[k] += hi
      }
    })
  )
  const analyze = createAnalysis((key) => {
    const k = keyIndex.get(key)!
    return [boxLo[k], boxHi[k]]
  })
  const { outputs, joint } = splitMemberOutputs(
    model.targets,
    memberOf,
    memberCount,
    (node) => analyze(node).interval[0] < 0
  )
  const outputValues = outputs.map((list) =>
    compileIntervalTargets(list, keyIndex)
  )
  // outputs of all members in one row, `offsets[m]` being the first of m
  const jointKeys = outputs.flatMap((list, m) =>
    list.map((_, i) => outputKey(m, i))
  )
  const total = jointKeys.length
  const offsets = outputs.map((_, m) =>
    outputs.slice(0, m).reduce((sum, list) => sum + list.length, 0)
  )
  const jointValues = compileIntervalTargets(
    joint,
    new Map(jointKeys.map((key, i) => [key, i]))
  )

  const outLo = new Float64Array(total)
  const outHi = new Float64Array(total)
  outputValues.forEach((values, m) => {
    const out = values(boxLo, boxHi)
    outputs[m].forEach((_, i) => {
      outLo[offsets[m] + i] = out[2 * i]
      outHi[offsets[m] + i] = out[2 * i + 1]
    })
  })
  const jointDirections = inputDirections(joint, jointKeys, outLo, outHi)
  const explore = createBuildSearch(model, [2, 4])
  const floors = model.minima.map(
    (x) => x - BOUND_TOLERANCE * Math.max(1, Math.abs(x))
  )
  /** Bound of the objective, or -Infinity if a constraint must fail. */
  function limitOf(out: ArrayLike<number>): number {
    for (let c = 0; c < floors.length; c++)
      if (out[2 * c + 3] < floors[c]) return Number.NEGATIVE_INFINITY
    return Number.isNaN(out[1]) ? Number.POSITIVE_INFINITY : out[1]
  }
  const inputsOf = (m: number) =>
    [...contributes[m]].filter((k) => directions[k] !== 0)
  /** The inputs of a member that are not set counts. */
  function statsOf(m: number): ReadonlySet<number> {
    const counts = new Set(model.countInputs(m).map(({ input }) => input))
    return new Set([...contributes[m]].filter((k) => !counts.has(k)))
  }
  // For linear bounds, the targets as functions of the inputs of m and the
  // outputs of all others, whose positions follow those of the inputs.
  const mixedIndex = new Map([...keys, ...jointKeys].map((key, i) => [key, i]))
  const mixedForms = outputs.map((list, m) =>
    compileAffineTargets(
      replaceReads(
        joint,
        new Map(list.map((node, i) => [outputKey(m, i), node]))
      ),
      mixedIndex,
      statsOf(m),
      true
    )
  )
  // The bounds of teams with certain set bonuses know nothing about minima.
  const states =
    floors.length || total < manyOutputs
      ? undefined
      : createSetStates({
          model,
          outputs,
          objective: joint[0],
          outputOf: (path) => JSON.parse(path),
          outputValues,
          valueOf(list) {
            const all = Float64Array.from(
              list.flatMap((out) => Array.from(out))
            )
            return jointValues(all, all)[1]
          },
          keyIndex,
          boxLo,
          boxHi,
          statsOf,
          inputsOf,
          explore,
        })
  /** Put a member's outputs into a joint box, at their best if known. */
  function place(lo: Float64Array, hi: Float64Array, m: number, range: Range) {
    for (let i = 0; i < outputs[m].length; i++) {
      const k = offsets[m] + i
      lo[k] = jointDirections[k] === 1 ? range.hi[i] : range.lo[i]
      hi[k] = jointDirections[k] === -1 ? range.lo[i] : range.hi[i]
    }
  }

  function runAll({ plans, run }: BuildPlans) {
    for (const plan of plans()) run(plan)
  }

  /** Extremes of every output over the member's builds, where they matter. */
  function outputRange(m: number): Range {
    const lo = outLo.slice(offsets[m], offsets[m] + outputs[m].length)
    const hi = outHi.slice(offsets[m], offsets[m] + outputs[m].length)
    outputs[m].forEach((node, i) => {
      const direction = jointDirections[offsets[m] + i]
      if (!direction) return
      // an output need not depend on the stats the way the targets do
      const own = inputDirections([node], keys, boxLo, boxHi)
      const values = compileIntervalTargets([node], keyIndex)
      for (const sign of [1, -1]) {
        if (direction === -sign) continue
        const linear = {
          targets: 1,
          stride: keys.length + 1,
          forms: compileAffineTargets(
            [sign === 1 ? node : (prod(-1, node) as OptNode)],
            keyIndex,
            statsOf(m),
            true
          ),
          limit: ([value]: Float64Array) => value,
        }
        let best = Number.NEGATIVE_INFINITY
        // a good build first: without one to beat, nothing can be left out
        for (const beam of [BEAM, undefined])
          runAll(
            explore(m, new Set(), {
              beam,
              linear,
              directions: own.map((x) => (x === 2 ? 2 : sign * x)),
              inputs: [...contributes[m]].filter((k) => own[k] !== 0),
              upper: (a, b) => {
                const out = values(a, b)
                return sign === 1 ? out[1] : -out[0]
              },
              threshold: () => best,
              found: (_, inputs) => {
                const out = values(inputs, inputs)
                const value = sign === 1 ? out[1] : -out[0]
                if (!(value <= best)) best = value
              },
            })
          )
        // an unknown extreme: the first enclosure stays
        if (!Number.isFinite(best)) continue
        if (sign === 1) hi[i] = Math.min(hi[i], best)
        else lo[i] = Math.max(lo[i], -best)
      }
    })
    return { lo, hi }
  }

  /**
   * The search for the builds of m without the banned artifacts that can be
   * part of a team above the threshold with the others in their ranges, and
   * that no other such build beats in all outputs.
   */
  function frontOf(
    { state, member: m, banned, ranges, beam }: Omit<BuildWork, 'parts'>,
    threshold: () => number
  ) {
    const size = outputs[m].length
    const lo = new Float64Array(total)
    const hi = new Float64Array(total)
    ranges.forEach((range, other) => {
      place(lo, hi, other, range)
    })
    const own: Range = {
      lo: new Float64Array(size),
      hi: new Float64Array(size),
    }
    const values = outputValues[m]
    let found: FrontPoint[] = []
    let room = FOUND_BUILDS
    /** Drops the builds found so far that others beat in all outputs. */
    function compact() {
      const data = new Float64Array(found.length * size)
      found.forEach(({ out }, i) => {
        data.set(out, i * size)
      })
      found = paretoRows({
        data,
        size: found.length,
        d: size,
        directions: jointDirections.subarray(offsets[m], offsets[m] + size),
      }).map((i) => found[i])
    }
    const mixedLo = new Float64Array(keys.length + total)
    const mixedHi = new Float64Array(keys.length + total)
    const mixedAt = new Float64Array(keys.length + total)
    mixedLo.set(lo, keys.length)
    mixedHi.set(hi, keys.length)
    const add = (point: FrontPoint) => {
      found.push(point)
      if (found.length < room) return
      compact()
      if (found.length > FRONT_LIMIT)
        throw new RangeError('Too many builds of a member to compare')
      room = Math.max(FOUND_BUILDS, 2 * found.length)
    }
    const builds = explore(m, banned, {
      beam,
      linear: {
        targets: joint.length,
        stride: keys.length + total + 1,
        forms: (a, b, point) => {
          mixedLo.set(a)
          mixedHi.set(b)
          if (point) mixedAt.set(point)
          return mixedForms[m](mixedLo, mixedHi, point && mixedAt)
        },
        limit: (targets) => {
          for (let c = 0; c < floors.length; c++)
            if (targets[c + 1] < floors[c]) return Number.NEGATIVE_INFINITY
          return targets[0]
        },
      },
      directions,
      inputs: inputsOf(m),
      upper: (a, b) => {
        const out = values(a, b)
        for (let i = 0; i < size; i++) {
          own.lo[i] = out[2 * i]
          own.hi[i] = out[2 * i + 1]
        }
        place(lo, hi, m, own)
        return limitOf(jointValues(lo, hi))
      },
      ...(state && states!.goalOf(state, m)),
      threshold,
      found: (ids, inputs) => {
        const ends = values(inputs, inputs)
        const out = Float64Array.from({ length: size }, (_, i) => ends[2 * i])
        if (!state || states!.has(state, m, out)) add({ ids, out })
      },
    })
    return {
      ...builds,
      add,
      result() {
        compact()
        return found
      },
    }
  }

  function treeOf(
    m: number,
    points: readonly FrontPoint[],
    shareOf: (out: Float64Array) => number
  ): FrontTree {
    const size = outputs[m].length
    const lo = new Float64Array(size).fill(Number.POSITIVE_INFINITY)
    const hi = new Float64Array(size).fill(Number.NEGATIVE_INFINITY)
    for (const { out } of points)
      for (let i = 0; i < size; i++) {
        if (out[i] < lo[i]) lo[i] = out[i]
        if (out[i] > hi[i]) hi[i] = out[i]
      }
    if (points.length === 1)
      return { lo, hi, point: points[0], share: shareOf(points[0].out) }
    let axis = 0
    let widest = -1
    for (let i = 0; i < size; i++) {
      const k = offsets[m] + i
      const width = (hi[i] - lo[i]) / (outHi[k] - outLo[k] || 1)
      if (width > widest) {
        widest = width
        axis = i
      }
    }
    const sorted = [...points].sort((a, b) => a.out[axis] - b.out[axis])
    const half = sorted.length >> 1
    const parts: FrontTree['parts'] = [
      treeOf(m, sorted.slice(0, half), shareOf),
      treeOf(m, sorted.slice(half), shareOf),
    ]
    return { lo, hi, parts, share: Math.max(...parts.map((x) => x.share)) }
  }

  const lo = new Float64Array(total)
  const hi = new Float64Array(total)
  function boundOf(trees: readonly FrontTree[], value: number): number {
    trees.forEach((tree, m) => {
      place(lo, hi, m, tree)
    })
    // `value` is that of a state, or infinite
    const limit = trees.reduce((x, { share }) => x * share, value)
    return Math.min(limit, limitOf(jointValues(lo, hi)))
  }
  /** Combinations of the fronts, the best first, as long as they beat it. */
  function* combinations(
    trees: readonly FrontTree[],
    threshold: () => number,
    value: number
  ): Generator<Combination, undefined> {
    const open = createHeap<readonly FrontTree[]>()
    open.push(boundOf(trees, value), trees)
    for (;;) {
      const top = open.pop()
      if (!top || top.value <= threshold()) return undefined
      // split the member whose halves leave the lowest bound
      let best: { trees: readonly FrontTree[]; value: number }[] | undefined
      let bestScore: [number, number] | undefined
      top.item.forEach((tree, m) => {
        if (!tree.parts) return
        const parts = tree.parts.map((part) => {
          const trees = top.item.map((other, i) => (i === m ? part : other))
          return { trees, value: boundOf(trees, value) }
        })
        const values = parts.map(({ value }) => value)
        const score: [number, number] = [
          Math.max(...values),
          Math.min(...values),
        ]
        if (
          !bestScore ||
          score[0] < bestScore[0] ||
          (score[0] === bestScore[0] && score[1] < bestScore[1])
        ) {
          best = parts
          bestScore = score
        }
      })
      if (best) {
        for (const { trees, value } of best)
          if (value > threshold()) open.push(value, trees)
      } else
        yield { value: top.value, points: top.item.map(({ point }) => point!) }
    }
  }

  /** Whether any team reaches a minimum, whatever its other values are. */
  function* reachable(c: number): SearchSteps<boolean> {
    const target = model.targets[c + 1]
    const { search } = createFrontSearch({
      ...model,
      targets: [target],
      minima: [],
      directions: inputDirections([target], keys, boxLo, boxHi),
    })!
    const minimum = model.minima[c]
    // a little less, since only what beats a record is a team
    const record =
      minimum - 4 * BOUND_TOLERANCE * Math.max(1, Math.abs(minimum))
    let reached = false
    const steps = search({
      record: () => record,
      onTeam: () => {
        reached = true
      },
    })
    for (const _ of steps) {
      if (reached) break
      yield undefined
    }
    return reached
  }

  /**
   * Search until the record is proven. Yields now and then, after a branch
   * with an upper bound of all teams still open; the caller may stop there.
   * With `shareAfterMs` it also yields work that takes long, see `SearchSteps`.
   */
  function* search({
    record,
    onTeam,
    shareAfterMs = Number.POSITIVE_INFINITY,
    onStage,
    log,
  }: FrontSearchOptions): SearchSteps {
    const threshold = thresholdOf(record)
    const none: ReadonlySet<string>[] = outputs.map(() => new Set<string>())
    /** Teams without the banned artifacts; `conflict` once it was looked at. */
    type Branch = { banned: typeof none; conflict?: Conflict }
    type Front = {
      banned: ReadonlySet<string>
      tree?: FrontTree
      /** All artifacts in its builds. */
      used: ReadonlySet<string>
    }
    /** Fronts of one search, computed when first needed. */
    function createBranches(
      ranges: readonly Range[],
      { beam, state }: { beam?: number; state?: SetState } = {}
    ) {
      const solved: Front[][] = outputs.map(() => [])
      /** How long the last front of each member took. */
      const spent = outputs.map(() => 0)
      /**
       * A front that is also the one without the banned artifacts: every build
       * it leaves out is no better than one of its own, which are still there.
       */
      const known = (m: number, banned: ReadonlySet<string>) =>
        solved[m].find(
          (front) =>
            [...front.banned].every((id) => banned.has(id)) &&
            ![...banned].some((id) => front.used.has(id))
        )
      const costOf = (banned: Branch['banned']) =>
        banned.map((ids, m) => (known(m, ids) ? 0 : spent[m] + 1))
      function* front(
        m: number,
        banned: ReadonlySet<string>
      ): SearchSteps<FrontTree | undefined> {
        const old = known(m, banned)
        if (old) return old.tree
        const started = performance.now()
        const work = {
          state,
          member: m,
          banned,
          ranges: ranges.map(({ lo, hi }) => ({ lo, hi })),
          beam,
        }
        const front = frontOf(work, threshold)
        const plans = front.plans()
        let next = 0
        const stage = beam ? 'draft' : 'builds'
        while (next < plans.length) {
          onStage?.({ stage, member: m, done: next, total: plans.length })
          const late = performance.now() - started >= shareAfterMs
          if (late && plans.length - next > 1) {
            const rest = plans.slice(next)
            for (const point of (yield { ...work, parts: rest }) ?? [])
              front.add(point as FrontPoint)
            break
          }
          front.run(plans[next++])
        }
        const points = front.result()
        const tree = points.length
          ? treeOf(m, points, state ? states!.shareOf(state, m) : () => 1)
          : undefined
        const used = new Set(points.flatMap(({ ids }) => ids))
        solved[m].push({ banned, tree, used })
        spent[m] = performance.now() - started
        log?.(
          `${beam ? 'draft' : 'front'} ${m}|${[...banned].join()}: ${points.length} in ${Math.round(spent[m])} ms`
        )
        return tree
      }
      const open = createHeap<Branch>()
      const seen = new Set<string>()
      /** Look at a part of the search, and keep it unless it is settled. */
      function* add(banned: Branch['banned']): SearchSteps {
        const key = banned.map((ids) => [...ids].sort().join()).join('|')
        if (seen.has(key)) return
        seen.add(key)
        const trees: FrontTree[] = []
        // what is quick may show that there is no team
        const cost = costOf(banned)
        const order = cost.map((_, m) => m).sort((a, b) => cost[a] - cost[b])
        for (const m of order) {
          const tree = yield* front(m, banned[m])
          if (!tree) return
          trees[m] = tree
        }
        for (const { value, points } of combinations(
          trees,
          threshold,
          state?.value ?? Number.POSITIVE_INFINITY
        )) {
          const conflict = conflictOf(points)
          if (conflict) {
            open.push(value, { banned, conflict })
            return
          }
          // the calculator decides; what is left of the part is no better
          onTeam(points.map(({ ids }) => ids))
        }
      }
      /** Look at the most promising part; its bound, or undefined at the end. */
      function* step(): SearchSteps<number | undefined> {
        let top = open.pop()
        // parts are not quite in the order of their bounds
        while (top && top.value <= threshold()) top = open.pop()
        if (!top) return undefined
        const { value, item } = top
        const { banned, conflict } = item
        // the draft looks at conflicts, too, but is a stage of its own
        if (!beam) onStage?.({ stage: 'conflicts' })
        log?.(`open ${open.size + 1}, limit ${value}`)
        if (!conflict) {
          yield* add(banned)
          return value
        }
        // Either this member does without the artifact, or all others do.
        const parts = [true, false].map((without) =>
          banned.map((ids, m) =>
            (m === conflict.member) === without
              ? new Set([...ids, conflict.id])
              : ids
          )
        )
        // Often one of them hardly cares, and a team as good as the bound is
        // found without computing the other's front again: that part waits.
        const [a, b] = parts.map((part) =>
          costOf(part).reduce((sum, x) => sum + x, 0)
        )
        if (b < a) parts.reverse()
        parts.forEach((part, i) => {
          open.push(
            value,
            { banned: part },
            value - (i + 1) * DELAY * Math.abs(value)
          )
        })
        return value
      }
      return { front, add, step }
    }

    type Branches = ReturnType<typeof createBranches>

    const box = outputs.map(
      (list, m): Range => ({
        lo: outLo.slice(offsets[m], offsets[m] + list.length),
        hi: outHi.slice(offsets[m], offsets[m] + list.length),
      })
    )
    // Without any team there is no record to leave out builds, so a minimum out
    // of reach would take long to notice.
    for (const [c] of floors.entries()) {
      onStage?.({ stage: 'minima', done: c, total: floors.length })
      if (!(yield* reachable(c))) return
    }
    if (yield* searchStates()) return
    // A weak record leaves out little, so look for a good team first.
    const draft = createBranches(box, { beam: DRAFT_BEAM })
    yield* draft.add(none)
    yield undefined
    for (let i = 0; i < DRAFT_STEPS; i++) {
      if ((yield* draft.step()) === undefined) break
      yield undefined
    }

    const ranges: Range[] = []
    for (const m of outputs.keys()) {
      onStage?.({ stage: 'ranges', member: m, done: m, total: memberCount })
      // hands over control first, so that the stage is seen
      yield undefined
      ranges.push(outputRange(m))
    }
    yield undefined
    const exact = createBranches(ranges)
    // Small fronts first: what they really reach narrows the larger ones. A
    // member that later does without an artifact reaches no more than this.
    const order = outputs
      .map((_, m) => m)
      .sort((a, b) => candidates(a) - candidates(b))
    for (const m of order) {
      const tree = yield* exact.front(m, none[m])
      if (!tree) return
      ranges[m] = tree
      yield undefined
    }
    yield* exact.add(none)
    for (;;) {
      const limit = yield* exact.step()
      if (limit === undefined) return
      yield limit
    }

    /**
     * The same search for each choice of set bonuses, with tighter bounds;
     * false if there are none for this objective.
     */
    function* searchStates(): SearchSteps<boolean> {
      if (!states) return false
      const choices = states.choices()
      if (!choices.every(states.supports)) return false
      const drafts = yield* workOn(
        { states: 'reference', parts: choices },
        0,
        2 * choices.length
      )
      const order = (a: SetState, b: SetState) => b.value - a.value
      drafts.sort(order)
      for (const state of drafts.slice(0, DRAFT_STATES)) {
        if (state.value <= threshold()) break
        const draft = createBranches(box, { beam: DRAFT_BEAM, state })
        yield* draft.add(none)
        yield undefined
        for (let i = 0; i < STATE_DRAFT_STEPS; i++) {
          if ((yield* draft.step()) === undefined) break
          yield undefined
        }
      }
      let open = drafts
      let done = choices.length
      const narrow: SetState[] = []
      while (open.length) {
        const parts = yield* workOn(
          { states: 'narrow', parts: open },
          done,
          done + open.length
        )
        done += open.length
        narrow.push(...parts.filter(({ tops }) => tops))
        open = parts.filter(({ tops }) => !tops)
        open.sort(order)
        const bounds = [...open, ...narrow].map(({ bound }) => bound)
        yield Math.max(threshold(), ...bounds)
      }
      const { largest } = states
      const last: { state: SetState; search: Branches; bound: number }[] = []
      for (const state of narrow) {
        const search = createBranches(box, { state })
        // now it is known what the largest member needs, and then the others
        const tree = yield* search.front(largest, none[largest])
        yield undefined
        if (!tree) continue
        state.tops![largest] = tree.share
        const bound = state.tops!.reduce((x, top) => x * top, state.value)
        last.push({ state, search, bound: Math.min(state.bound, bound) })
      }
      last.sort((a, b) => b.bound - a.bound)
      for (const [i, { state, search, bound }] of last.entries()) {
        const later = last[i + 1]?.bound ?? Number.NEGATIVE_INFINITY
        yield bound
        if (bound <= threshold()) return true
        if (!(yield* enclose(state, search))) continue
        yield* search.add(none)
        for (;;) {
          const limit = yield* search.step()
          if (limit === undefined) break
          yield Math.max(Math.min(limit, bound), later)
        }
      }
      return true
    }
    /** Finds the hull of a state with boxed members; false if it is empty. */
    function* enclose(state: SetState, search: Branches): SearchSteps<boolean> {
      const isBoxed = (m: number) => states!.isBoxed(state, m)
      if (!none.some((_, m) => isBoxed(m))) return true
      const hull: ArrayLike<number>[] = []
      for (const m of outputs.keys()) {
        if (isBoxed(m)) hull[m] = state.reference[m]
        else {
          const tree = yield* search.front(m, none[m])
          if (!tree) return false
          // those left out of the front may be above it where less is better
          hull[m] = tree.hi.map((x, i) => {
            const k = offsets[m] + i
            return jointDirections[k] === 1 ? x : outHi[k]
          })
        }
      }
      state.hull = hull
      return true
    }
    function* workOn(
      work: StateWork,
      done: number,
      total: number
    ): SearchSteps<SetState[]> {
      onStage?.({ stage: 'states', done, total })
      if (Number.isFinite(shareAfterMs) && work.parts.length > 1)
        return ((yield work) ?? []) as SetState[]
      const results: SetState[] = []
      for (const part of work.parts) {
        onStage?.({ stage: 'states', done: done++, total })
        yield undefined
        results.push(
          ...workOnStates({ ...work, parts: [part] } as StateWork, threshold)
        )
      }
      return results
    }
  }

  function workOnStates(work: StateWork, threshold: () => number): SetState[] {
    return work.states === 'reference'
      ? work.parts.flatMap((choice) => states!.reference(choice) ?? [])
      : states!.narrow(work.parts, threshold, NARROW_MS)
  }

  return {
    search,
    /** Does work that `search` gave away; `record` as in its options. */
    work(work: FrontWork, record: () => number | undefined): FrontResult[] {
      if ('states' in work) return workOnStates(work, thresholdOf(record))
      const front = frontOf(work, thresholdOf(record))
      for (const plan of work.parts) front.run(plan)
      return front.result()
    },
  }

  function candidates(m: number) {
    return model.pools[m].reduce((sum, pool) => sum + pool.length, 0)
  }
}

const thresholdOf = (record: () => number | undefined) => () => {
  const objective = record()
  return objective === undefined
    ? Number.NEGATIVE_INFINITY
    : improvementThreshold(objective)
}

/** The nodes with some of the inputs replaced by other nodes. */
function replaceReads(
  nodes: readonly OptNode[],
  by: ReadonlyMap<string, OptNode>
): OptNode[] {
  const done = new Map<OptNode, OptNode>()
  function replace(node: OptNode): OptNode {
    let result = done.get(node)
    if (result) return result
    const operands = node.operands as OptNode[]
    if (node.operation === 'read') result = by.get(node.path[1]) ?? node
    else if (operands.length)
      result = { ...node, operands: operands.map(replace) } as OptNode
    else result = node
    done.set(node, result)
    return result
  }
  return nodes.map(replace)
}

/** An artifact that a combination uses twice, and one of its users. */
type Conflict = { id: string; member: number }

function conflictOf(points: readonly FrontPoint[]): Conflict | undefined {
  const users = new Map<string, number>()
  for (const [m, { ids }] of points.entries())
    for (const id of ids) {
      const member = users.get(id)
      if (member !== undefined) return { id, member }
      users.set(id, m)
    }
  return undefined
}

/** A priority queue: the highest priority first, by default the value. */
function createHeap<T>() {
  const heap: { value: number; item: T; priority: number }[] = []
  return {
    get size() {
      return heap.length
    },
    push(value: number, item: T, priority = value) {
      let i = heap.push({ value, item, priority }) - 1
      while (i) {
        const up = (i - 1) >> 1
        if (heap[up].priority >= heap[i].priority) break
        ;[heap[up], heap[i]] = [heap[i], heap[up]]
        i = up
      }
    },
    pop() {
      const top = heap[0]
      const last = heap.pop()
      if (!heap.length || !last) return top
      heap[0] = last
      for (let i = 0; ; ) {
        let next = 2 * i + 1
        if (next >= heap.length) break
        if (
          next + 1 < heap.length &&
          heap[next + 1].priority > heap[next].priority
        )
          next++
        if (heap[i].priority >= heap[next].priority) break
        ;[heap[next], heap[i]] = [heap[i], heap[next]]
        i = next
      }
      return top as typeof top | undefined
    },
  }
}
