import type { OptNode } from '@genshin-optimizer/gi/wr'
import { constant } from '@genshin-optimizer/gi/wr'
import { compileIntervalTargets } from './bounds.js'
import type { BuildGoal, BuildPlans } from './memberBuilds.js'
import type { TeamModel } from './model.js'
import { inputDirections } from './monotonicity.js'
import { paretoRows } from './pareto.js'
import {
  createScoreForms,
  createSeparable,
  exponentChoices,
  type MemberScore,
  type Separable,
} from './separable.js'

/**
 * Teams whose members have certain set bonuses, as far as these matter to
 * others or decide between formulas. Plain data, to be sent between threads.
 *
 * It may be only a part of them: a member whose exponent is infinite is
 * *boxed*, that is, none of its outputs exceeds the reference's. Its share is
 * then 1 at most, and the finite exponents have to do with the others alone.
 */
export type SetState = {
  /** The bonuses of each member, as `bonusesOf` puts them. */
  bonuses: string[]
  /** Outputs of good builds with these bonuses, or those of a box, ... */
  reference: number[][]
  /** ... and their objective. */
  value: number
  /** Of the members, see `Separable`. */
  exponents: number[]
  /** The objective of these teams is at most this, as far as it is known. */
  bound: number
  /**
   * Once the state is *narrow*: the greatest shares of the members' builds, or
   * a little more. That of the largest member is 1 until its front is known.
   */
  tops?: number[]
  /** The most that the outputs of each member are, as soon as that is known. */
  hull?: ArrayLike<number>[]
  /** The member that is boxed next, by the outputs that its builds can have. */
  next?: { member: number; outputs: number[][] }
}
/** Members' set bonuses, before any builds with them are known. */
export type SetChoice = Pick<SetState, 'bonuses'>

/** What a build has to be worth and how it is found, see `BuildGoal`. */
type StateGoal = Pick<
  BuildGoal,
  'directions' | 'inputs' | 'accepts' | 'upper' | 'linear'
>

export type StateContext = {
  model: TeamModel
  /** See `splitMemberOutputs`; `objective` reads the outputs. */
  outputs: readonly (readonly OptNode[])[]
  objective: OptNode
  outputOf: (path: string) => [member: number, index: number]
  /** Enclosures of a member's outputs, lower and upper ends by turns. */
  outputValues: readonly ((
    lo: Float64Array,
    hi: Float64Array
  ) => Float64Array)[]
  /** The objective of builds with these outputs. */
  valueOf: (outputs: readonly ArrayLike<number>[]) => number
  keyIndex: ReadonlyMap<string, number>
  /** The box of everything that is reachable at all. */
  boxLo: Float64Array
  boxHi: Float64Array
  /** The inputs of a member that are not set counts. */
  statsOf: (m: number) => ReadonlySet<number>
  /** The inputs of a member that matter. */
  inputsOf: (m: number) => number[]
  explore: (
    m: number,
    banned: ReadonlySet<string>,
    goal: BuildGoal
  ) => BuildPlans
}

/** More choices of bonuses than this are not worth looking at one by one. */
const MAX_STATES = 300
/** Partial builds kept while looking for a reference, and for a top score. */
const REFERENCE_BEAM = 8
const REFERENCE_PLANS = 10
const TOP_BEAM = 30
const REFERENCE_ROUNDS = 4
/**
 * Where nothing suggests a team above the threshold, the bound of each member
 * gets this much room, or more, as a logarithm by the member's effort. With
 * less it is quicker to look at parts of the state.
 */
const LEAST_ROOM = 0.002
/** The same, where that does not show anything. */
const SPARE = 0.0005
/** How far above the threshold the bound of a narrow state may be. */
const NARROW = 0.035
/**
 * How much the shares of builds may differ that are taken together, and after
 * how many looks at such builds it is that much more: there can be millions.
 */
const COARSE = 0.01
const COARSER_EVERY = 300
/** A box is divided until its objective is below this share of the threshold. */
const NEAR = 0.99
/** Outputs collected before those that others exceed are dropped. */
const FOUND_OUTPUTS = 50_000
/** More different outputs than this would fill the memory. */
const OUTPUTS_LIMIT = 300_000
/** Where the search for a reference starts, between the least and most stats. */
const START = 0.6
const NONE: ReadonlySet<string> = new Set()

/**
 * Divides the search by the members' set bonuses. With those given, the
 * objective has the bounds of `createSeparable`, which are far tighter than
 * those that hold for all teams at once.
 *
 * Returns undefined for objectives that do not have such bounds.
 */
export function createSetStates(context: StateContext) {
  const { model, outputs, outputValues, boxLo, boxHi, keyIndex } = context
  const countInputs = outputs.map((_, m) =>
    model.countInputs(m).map(({ input }) => input)
  )
  const isCount = new Set(countInputs.flat())
  const readsOnlyCounts = (node: OptNode): boolean =>
    node.operation === 'read'
      ? isCount.has(keyIndex.get(node.path[1])!)
      : (node.operands as OptNode[]).every(readsOnlyCounts)
  const fixed = outputs.map((list) => list.map(readsOnlyCounts))
  const ends = outputValues.map((values, m) => {
    const out = values(boxLo, boxHi)
    return [0, 1].map((end) => outputs[m].map((_, i) => out[2 * i + end]))
  })

  // More of a stat must be better in the scores as it is in the targets.
  for (const [m, list] of outputs.entries()) {
    const own = inputDirections(
      list.filter((_, i) => !fixed[m][i]),
      model.keys,
      boxLo,
      boxHi
    )
    for (const k of context.statsOf(m)) {
      if (own[k] !== 0 && own[k] !== 1) return undefined
      if (own[k] && model.directions[k] !== 1) return undefined
    }
  }

  /** Numbers that the objective compares outputs with. */
  const comparedWith = outputs.map((list) => list.map(() => new Set<number>()))
  const seen = new Set<OptNode>()
  function findComparisons(node: OptNode) {
    if (seen.has(node)) return
    seen.add(node)
    const operands = node.operands as OptNode[]
    operands.forEach(findComparisons)
    if (node.operation !== 'threshold') return
    const [value, at] = operands
    if (value.operation !== 'read' || at.operation !== 'const') return
    const [m, i] = context.outputOf(value.path[1])
    comparedWith[m][i].add(at.value)
  }
  findComparisons(context.objective)

  /**
   * What the others see of a member's set counts. Only thresholds read counts,
   * so a plain count is as good as any other between the same thresholds.
   */
  function bonusesOf(m: number, counts: Float64Array): string {
    const out = outputValues[m](counts, counts)
    return outputs[m]
      .flatMap(({ operation }, i) => {
        if (!fixed[m][i]) return []
        const value = out[2 * i]
        return operation === 'read'
          ? Math.max(0, ...[...comparedWith[m][i]].filter((at) => value >= at))
          : value
      })
      .join()
  }
  const choices = outputs.map((_, m) => {
    const counts = new Float64Array(model.inputCount)
    const found = new Set([bonusesOf(m, counts)])
    // a build has at most two bonuses
    countInputs[m].forEach((a, i) => {
      for (const pieces of [2, 4]) {
        counts[a] = pieces
        found.add(bonusesOf(m, counts))
        counts[a] = 2
        for (const b of countInputs[m].slice(i + 1)) {
          counts[b] = 2
          found.add(bonusesOf(m, counts))
          counts[b] = 0
        }
        counts[a] = 0
      }
    })
    return [...found]
  })
  if (choices.reduce((n, { length }) => n * length, 1) > MAX_STATES)
    return undefined

  /** The outputs that scores read; bonuses are not looked at again. */
  const statValues = outputs.map((list, m) =>
    compileIntervalTargets(
      list.map((node, i) => (fixed[m][i] ? (constant(0) as OptNode) : node)),
      keyIndex
    )
  )

  const separate = createSeparable(
    context.objective,
    context.outputOf,
    fixed,
    ends.map(([lo]) => lo),
    ends.map(([, hi]) => hi)
  )
  const formsOf: ReturnType<typeof createScoreForms>[] = []
  const formsFor = (m: number) =>
    (formsOf[m] ??= createScoreForms(outputs[m], keyIndex, context.statsOf(m)))

  /** Goal of the builds of a member with certain bonuses. */
  function goalOf(
    m: number,
    bonuses: string,
    member: MemberScore,
    /** What the bound of a score says about what is looked for. */
    worth: (score: number) => number
  ): StateGoal {
    return {
      directions: model.directions,
      inputs: context.inputsOf(m),
      accepts: (counts) => bonusesOf(m, counts) === bonuses,
      upper: (lo, hi) => worth(member.score(statValues[m](lo, hi), 2, 1)),
      linear: {
        targets: 1,
        stride: model.inputCount + 1,
        forms: formsFor(m)(member, Math.round(1 / member.power)),
        limit: ([score]) => worth(score),
      },
    }
  }
  /** The build with the greatest score above `floor`, if there is any. */
  function best(
    m: number,
    goal: StateGoal,
    floor: number,
    beams: (number | undefined)[],
    /** Look at a few plans only and at bounds that are quick to compute. */
    rough = false
  ) {
    let top = floor
    let build: { ids: string[]; out: number[] } | undefined
    for (const beam of beams) {
      const { plans, run } = context.explore(m, NONE, {
        ...goal,
        ...(rough && { linear: undefined, beamPlans: REFERENCE_PLANS }),
        beam,
        threshold: () => top,
        found: (ids, inputs) => {
          const out = outputValues[m](inputs, inputs)
          const score = goal.upper(inputs, inputs)
          if (!(score > top)) return
          top = score
          build = { ids, out: outputs[m].map((_, i) => out[2 * i]) }
        },
      })
      for (const plan of plans()) run(plan)
    }
    return { top, build }
  }

  /** The last state that was looked at: threads get one in many parts. */
  let latest: { key: string; separable: Separable } | undefined
  function separableOf(state: SetState): Separable {
    const { bonuses, value, reference, exponents } = state
    const key = JSON.stringify([bonuses, value, reference, exponents])
    if (latest?.key !== key)
      latest = { key, separable: separate(reference, value, exponents)! }
    return latest.separable
  }

  function separateAt(reference: number[][], exponents?: number[]): Separable {
    const value = context.valueOf(reference)
    const separable = separate(reference, value, exponents)
    // the search gives up then, as it does with too many builds
    if (!separable) throw new RangeError('No bounds for these set bonuses')
    return separable
  }
  /**
   * The goal to raise the objective next to the others' reference, of which it
   * is a part; `now` is that of the member's own reference.
   */
  function gainGoal(m: number, bonuses: string, reference: number[][]) {
    const member = separateAt(reference).members[m]
    const { gain } = member
    return {
      ...goalOf(m, bonuses, { ...member, score: gain, power: 1 }, (x) => x),
      now: gain(reference[m]),
    }
  }
  /** Outputs to start from: any stats will do, but with the right bonuses. */
  function start(bonuses: readonly string[]) {
    const at = boxLo.map((x, k) => x + START * (boxHi[k] - x))
    return outputs.map((_, m) => {
      const out = outputValues[m](at, at)
      const values = bonuses[m].split(',').map(Number)
      let next = 0
      return outputs[m].map((_, i) =>
        fixed[m][i] ? values[next++] : out[2 * i]
      )
    })
  }

  const sizeOf = (m: number) =>
    model.pools[m].reduce((sum, pool) => sum + pool.length, 0)
  const largest = outputs
    .map((_, m) => m)
    .reduce((a, b) => (sizeOf(b) > sizeOf(a) ? b : a))

  /** The members, those with many artifacts last, `largest` at the end. */
  const byEffort = outputs
    .map((_, m) => m)
    .sort(
      (a, b) =>
        Number(a === largest) - Number(b === largest) || sizeOf(a) - sizeOf(b)
    )
  const isBoxed = ({ exponents }: SetState, m: number) =>
    !Number.isFinite(exponents[m])
  const freeOf = (state: SetState) => byEffort.filter((m) => !isBoxed(state, m))
  /** All choices of finite exponents for the members that are not boxed. */
  function exponentListsOf(state: SetState): number[][] {
    const free = freeOf(state)
    return exponentChoices(free.length).map((list) =>
      state.exponents.map((exponent, m) => list[free.indexOf(m)] ?? exponent)
    )
  }
  /**
   * How long it takes to go through the builds of a member, roughly: a high
   * exponent needs more room below the threshold to be as quick as a low one.
   */
  const effortOf = (m: number, exponent: number) =>
    (m === largest ? 3 : 1) * Math.sqrt(exponent)
  /**
   * The exponents to go on with, by the tops known so far: those that show with
   * the least effort that the bound is `most` or less, if any do, else those
   * with the lowest bound.
   */
  function choose(
    lists: readonly number[][],
    free: readonly number[],
    tops: readonly ReadonlyMap<number, number>[],
    most: number
  ) {
    // a top never falls as the exponent grows, and is that of the reference, 1,
    // or more
    const atLeast = (m: number, exponent: number) =>
      Math.max(
        1,
        ...[...tops[m]].flatMap(([x, top]) => (x <= exponent ? top : []))
      )
    const choices = lists.map((exponents) => {
      const bound = free.reduce((x, m) => x * atLeast(m, exponents[m]), 1)
      const effort = free.reduce((x, m) => x + effortOf(m, exponents[m]), 0)
      return { exponents, bound, room: Math.log(most / bound) / effort }
    })
    return choices.some(({ room }) => room > 0)
      ? choices.reduce((a, b) => (b.room > a.room ? b : a))
      : choices.reduce((a, b) => (b.bound < a.bound ? b : a))
  }

  /** The state with better builds of the members that are not boxed. */
  function improve(state: SetState): SetState {
    let { reference, value } = state
    for (let round = 0; round < REFERENCE_ROUNDS; round++) {
      for (const m of outputs.keys()) {
        if (isBoxed(state, m)) continue
        const goal = gainGoal(m, state.bonuses[m], reference)
        const floor = goal.now * (1 + 1e-9)
        const { build } = best(m, goal, floor, [REFERENCE_BEAM], true)
        if (build)
          reference = reference.map((old, i) => (i === m ? build.out : old))
      }
      const now = context.valueOf(reference)
      if (!(now > value * (1 + 1e-6))) break
      value = now
    }
    return { ...state, reference, value: context.valueOf(reference) }
  }

  /**
   * Shows that no team of the state exceeds the threshold, and returns nothing;
   * or returns the state divided into parts, by the builds of a member.
   */
  function look(state: SetState, threshold: number): SetState[] {
    const { bonuses, reference, value } = state
    const free = freeOf(state)
    const lists = exponentListsOf(state)
    /** By exponent: greatest shares of the members' builds, as far as known. */
    const tops = outputs.map(() => new Map<number, number>())
    const goals = outputs.map(() => new Map<number, StateGoal>())
    function goalWith(m: number, exponent: number) {
      let goal = goals[m].get(exponent)
      if (!goal) {
        // the others' exponents do not matter to the member
        const { members } = separateAt(
          reference,
          outputs.map(() => exponent)
        )
        goal = goalOf(
          m,
          bonuses[m],
          members[m],
          (score) => score ** (1 / exponent)
        )
        goals[m].set(exponent, goal)
      }
      return goal
    }
    // a little less, so that rounding does not matter
    const most = (threshold / value) * (1 - 1e-9)
    for (;;) {
      const { exponents, room } = choose(lists, free, tops, most)
      const unknown = free.find((m) => !tops[m].has(exponents[m]))
      if (unknown !== undefined) {
        const exponent = exponents[unknown]
        const goal = goalWith(unknown, exponent)
        const { top } = best(unknown, goal, 1, [REFERENCE_BEAM], true)
        tops[unknown].set(exponent, top)
        continue
      }
      // It takes no exact tops, only that no build is above its part of what is
      // to spare. If there is nothing to spare, a little more than the tops
      // that are known is as good.
      const isEnough = room > LEAST_ROOM
      const spareOf = (m: number) =>
        isEnough ? room : m === largest ? LEAST_ROOM : SPARE
      const found = outputs.map(() => 1)
      /** Whether it is time for fronts, if this is the largest member's top. */
      const isClose = (top: number) =>
        !isEnough && found.reduce((x, y) => x * y, top) <= most * (1 + NARROW)
      const isShown = free.every((m) => {
        if (m === largest && isClose(tops[m].get(exponents[m])!)) return true
        const exponent = exponents[m]
        const floor =
          tops[m].get(exponent)! * Math.exp(spareOf(m) * effortOf(m, exponent))
        for (const beam of [TOP_BEAM, undefined]) {
          found[m] = best(m, goalWith(m, exponent), floor, [beam]).top
          if (found[m] > floor) break
        }
        if (!(found[m] > floor)) return true
        tops[m].set(exponent, found[m])
        return false
      })
      if (!isShown) continue
      if (isEnough) return []
      if (isClose(tops[largest].get(exponents[largest])!))
        return [
          {
            ...state,
            exponents,
            tops: found.map((top, m) => (m === largest ? 1 : top)),
          },
        ]

      const bound = found.reduce((x, top) => x * top, value)
      // boxed, a member no longer adds to the bound; few artifacts are soon seen
      const gainOf = (m: number) => Math.log(found[m]) / sizeOf(m)
      const member = free
        .filter((m) => m !== largest)
        .reduce((a, b) => (gainOf(b) > gainOf(a) ? b : a))
      const list = outputsOf(
        member,
        goalWith(member, exponents[member]),
        (most * value * found[member]) / bound,
        found[member]
      )
      if (!list.length) return []
      return [
        {
          ...state,
          bound: Math.min(state.bound, bound),
          next: { member, outputs: list },
        },
      ]
    }
  }
  /**
   * Outputs that every build of the member with a share between the floor and
   * the top has at most: some of these for each. Builds that are much the same
   * are taken together.
   */
  function outputsOf(
    m: number,
    goal: StateGoal,
    floor: number,
    top: number
  ): number[][] {
    const d = outputs[m].length
    const directions = outputs[m].map(() => 1)
    let list: number[][] = []
    let room = FOUND_OUTPUTS
    let seen = 0
    function compact() {
      const data = Float64Array.from(list.flat())
      list = paretoRows({ data, size: list.length, d, directions }).map(
        (i) => list[i]
      )
    }
    const { plans, run } = context.explore(m, NONE, {
      ...goal,
      threshold: () => floor,
      cover: (least, most) => {
        const ends = outputValues[m](most, most)
        const out = outputs[m].map((_, i) => ends[2 * i])
        if (list.some((other) => other.every((x, i) => out[i] <= x)))
          return true
        const share = goal.upper(most, most)
        const spread = 1 + COARSE * (1 + seen++ / COARSER_EVERY)
        // more than the top would raise the bound of the state
        if (share > top && share > goal.upper(least, least) * spread)
          return false
        list.push(out)
        return true
      },
      found: (_, inputs) => {
        const out = outputValues[m](inputs, inputs)
        list.push(outputs[m].map((_, i) => out[2 * i]))
        if (list.length < room) return
        compact()
        if (list.length > OUTPUTS_LIMIT)
          throw new RangeError('Too many builds of a member to compare')
        room = Math.max(FOUND_OUTPUTS, 2 * list.length)
      },
    })
    for (const plan of plans()) run(plan)
    compact()
    return list
  }
  /** Boxes the next member, or returns the halves of its builds. */
  function box(
    state: SetState,
    { member, outputs: list }: NonNullable<SetState['next']>,
    threshold: number
  ): SetState[] {
    const top = outputs[member].map((_, i) =>
      list.reduce((x, out) => Math.max(x, out[i]), Number.NEGATIVE_INFINITY)
    )
    const reference = state.reference.map((out, m) =>
      m === member ? top : out
    )
    let boxed: SetState = {
      bonuses: state.bonuses,
      reference,
      value: context.valueOf(reference),
      exponents: state.exponents.map((exponent, m) =>
        m === member ? Number.POSITIVE_INFINITY : exponent
      ),
      bound: state.bound,
    }
    if (freeOf(boxed).length === 1) {
      boxed.exponents[largest] = 1
      boxed.tops = outputs.map(() => 1)
      // the bound is exact now, so only this member's builds are to be seen
      if (boxed.value <= threshold) {
        const goal = gainGoal(largest, boxed.bonuses[largest], reference)
        const floor = (threshold / boxed.value) * (1 - 1e-9)
        if (!(best(largest, goal, floor, [undefined]).top > floor)) return []
      }
      if (list.length === 1) return [boxed]
    } else {
      if (boxed.value <= threshold) boxed = improve(boxed)
      if (list.length === 1 || boxed.value < threshold * NEAR) return [boxed]
    }
    // halves of the output that differs most
    let axis = 0
    let widest = 0
    top.forEach((hi, i) => {
      const lo = list.reduce((x, out) => Math.min(x, out[i]), hi)
      const width = hi > 0 ? 1 - lo / hi : 0
      if (width > widest) {
        widest = width
        axis = i
      }
    })
    const sorted = [...list].sort((a, b) => a[axis] - b[axis])
    const half = sorted.length >> 1
    return [sorted.slice(0, half), sorted.slice(half)].map((outputs) => ({
      ...state,
      next: { member, outputs },
    }))
  }
  return {
    choices(): SetChoice[] {
      let result: string[][] = [[]]
      for (const list of choices)
        result = result.flatMap((before) =>
          list.map((bonuses) => [...before, bonuses])
        )
      return result.map((bonuses) => ({ bonuses }))
    },

    /** Whether the objective has bounds with these bonuses. */
    supports({ bonuses }: SetChoice): boolean {
      const reference = start(bonuses)
      return !!separate(reference, context.valueOf(reference))
    },

    /** Good builds with these bonuses, or undefined if a member has none. */
    reference({ bonuses }: SetChoice): SetState | undefined {
      let reference = start(bonuses)
      const hasBuild = outputs.map(() => false)
      let value = Number.NEGATIVE_INFINITY
      for (let round = 0; round < REFERENCE_ROUNDS; round++) {
        // one after the other gets the best build next to the others'
        for (const m of outputs.keys()) {
          const goal = gainGoal(m, bonuses[m], reference)
          const floor = hasBuild[m]
            ? goal.now * (1 + 1e-9)
            : Number.NEGATIVE_INFINITY
          let { build } = best(m, goal, floor, [REFERENCE_BEAM], true)
          if (!build) {
            if (hasBuild[m]) continue
            // only a search through all builds can tell that there is none
            build = best(m, goal, floor, [undefined]).build
            if (!build) return undefined
          }
          const { out } = build
          hasBuild[m] = true
          reference = reference.map((old, i) => (i === m ? out : old))
        }
        const now = context.valueOf(reference)
        if (!(now > value * (1 + 1e-9))) break
        value = now
      }
      return {
        bonuses,
        reference,
        value: context.valueOf(reference),
        exponents: outputs.map(() => outputs.length),
        bound: Number.POSITIVE_INFINITY,
      }
    },

    /** The member with the most artifacts, which is never boxed. */
    largest,
    isBoxed,
    /**
     * What is left of the states once those without a team above the threshold
     * are gone: narrow ones, and what there was no time for.
     */
    narrow(
      states: readonly SetState[],
      threshold: () => number,
      ms: number
    ): SetState[] {
      const end = performance.now() + ms
      const open = [...states]
      const narrow: SetState[] = []
      do {
        const state = open.pop()
        if (!state) break
        if (state.tops) narrow.push(state)
        else if (state.next) open.push(...box(state, state.next, threshold()))
        else open.push(...look(state, threshold()))
      } while (performance.now() < end)
      return [...narrow, ...open]
    },
    /** Whether a build of the member is in the state, given its outputs. */
    has(state: SetState, m: number, out: ArrayLike<number>): boolean {
      return (
        !isBoxed(state, m) || state.reference[m].every((hi, i) => out[i] <= hi)
      )
    },

    /** What the member's builds have to do with the bound of its teams. */
    goalOf(state: SetState, m: number): StateGoal {
      const { bonuses, value, tops, hull } = state
      if (isBoxed(state, m)) {
        // the state says nothing about its share, so compare with the hull
        const member = separateAt(hull!.map((out) => Array.from(out))).members[
          m
        ]
        const most = context.valueOf(hull!)
        return goalOf(
          m,
          bonuses[m],
          { ...member, score: member.gain, power: 1 },
          (score) => most * score
        )
      }
      const member = separableOf(state).members[m]
      const rest = (tops ?? []).reduce(
        (x, top, i) => (i === m ? x : x * top),
        value
      )
      return goalOf(
        m,
        bonuses[m],
        member,
        (score) => rest * score ** member.power
      )
    },
    /** The part of a member's build in the bound of a team, times `value`. */
    shareOf(state: SetState, m: number) {
      const { score, power } = separableOf(state).members[m]
      return (outputs: ArrayLike<number>) => score(outputs) ** power
    },
  }
}
