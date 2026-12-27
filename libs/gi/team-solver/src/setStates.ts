import type { OptNode } from '@genshin-optimizer/gi/wr'
import { constant } from '@genshin-optimizer/gi/wr'
import { compileIntervalTargets } from './bounds.js'
import type { BuildGoal, BuildPlans } from './memberBuilds.js'
import type { TeamModel } from './model.js'
import { inputDirections } from './monotonicity.js'
import type { Team } from './problem.js'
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
 */
export type SetState = {
  /** The bonuses of each member, as `bonusesOf` puts them. */
  bonuses: string[]
  /** Good builds with these bonuses, which may share artifacts, ... */
  team: Team
  /** ... their outputs ... */
  reference: number[][]
  /** ... and their objective. */
  value: number
  /** Of the members, see `Separable`. */
  exponents: number[]
  /**
   * The greatest `shareOf` of each member's builds, as soon as it is known. The
   * objective of any team is at most `value` times these.
   */
  tops: number[]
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

  function separateAt(reference: number[][]): Separable {
    const separable = separate(reference, context.valueOf(reference))
    // the search gives up then, as it does with too many builds
    if (!separable) throw new RangeError('No bounds for these set bonuses')
    return separable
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

  const itself = (score: number) => score
  const boundOf = ({ value, tops }: SetState) =>
    tops.reduce((x, top) => x * top, value)
  /** The state with the tops of all members but the largest. */
  function withTops(state: SetState): SetState {
    const { members } = separableOf(state)
    const tops: number[] = []
    for (const [m, member] of members.entries()) {
      if (m === largest) continue
      const goal = goalOf(m, state.bonuses[m], member, itself)
      const floor = member.score(state.reference[m])
      const { top } = best(m, goal, floor, [TOP_BEAM, undefined])
      tops[m] = top ** member.power
    }
    return { ...state, tops }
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
      const team: string[][] = []
      let value = Number.NEGATIVE_INFINITY
      for (let round = 0; round < REFERENCE_ROUNDS; round++) {
        // one after the other gets the best build next to the others'
        for (const m of outputs.keys()) {
          const { members } = separateAt(reference)
          const { gain } = members[m]
          const goal = goalOf(
            m,
            bonuses[m],
            { ...members[m], score: gain, power: 1 },
            itself
          )
          const floor = team[m]
            ? gain(reference[m]) * (1 + 1e-9)
            : Number.NEGATIVE_INFINITY
          let { build } = best(m, goal, floor, [REFERENCE_BEAM], true)
          if (!build) {
            if (team[m]) continue
            // only a search through all builds can tell that there is none
            build = best(m, goal, floor, [undefined]).build
            if (!build) return undefined
          }
          const { out } = build
          team[m] = build.ids
          reference = reference.map((old, i) => (i === m ? out : old))
        }
        const now = context.valueOf(reference)
        if (!(now > value * (1 + 1e-9))) break
        value = now
      }
      return {
        bonuses,
        team,
        reference,
        value: context.valueOf(reference),
        exponents: exponentChoices(outputs.length)[0],
        tops: [],
      }
    },

    /** The member with the most artifacts, whose top would take long. */
    largest,
    withTops,
    /** The same with the exponents that seem to give the lowest bound. */
    tightened(state: SetState): SetState {
      const { bonuses, reference, value } = state
      const tops = outputs.map(() => new Map<number, number>())
      /** About the greatest share of the member's builds. */
      function topOf(m: number, exponent: number) {
        let top = tops[m].get(exponent)
        if (top === undefined) {
          // the others' exponents do not matter to the member
          const { members } = separate(
            reference,
            value,
            outputs.map(() => exponent)
          )!
          const goal = goalOf(m, bonuses[m], members[m], itself)
          const floor = members[m].score(reference[m])
          top =
            best(m, goal, floor, [REFERENCE_BEAM], true).top ** (1 / exponent)
          tops[m].set(exponent, top)
        }
        return top
      }
      const choices = exponentChoices(outputs.length)
      state.exponents.forEach((exponent, m) => {
        if (m !== largest) tops[m].set(exponent, state.tops[m])
      })
      const looked = new Set([state.exponents])
      let result = state
      const boundWith = (exponents: number[]) =>
        exponents.reduce((x, exponent, m) => x * topOf(m, exponent), 1)
      for (;;) {
        const exponents = choices.reduce((a, b) =>
          boundWith(b) < boundWith(a) ? b : a
        )
        // what looks best now has been looked at, with its real tops
        if ([...looked].some((x) => x.join() === exponents.join()))
          return result
        looked.add(exponents)
        const next = withTops({ ...state, exponents })
        next.tops.forEach((top, m) => {
          tops[m].set(exponents[m], top)
        })
        if (boundOf(next) < boundOf(result)) result = next
      }
    },

    /** No team of the state exceeds this, if all tops are known. */
    boundOf,

    /** How much a member with this score leaves possible for the objective. */
    worthOf(state: SetState, m: number) {
      const { value, members } = separableOf(state)
      // a top that is unknown is the reference's
      const rest = state.tops.reduce(
        (x, top, i) => (i === m ? x : x * top),
        value
      )
      return (score: number) => rest * score ** members[m].power
    },
    /** What the member's builds have to do with the bound of its teams. */
    goalOf(state: SetState, m: number): StateGoal {
      const { members } = separableOf(state)
      return goalOf(m, state.bonuses[m], members[m], this.worthOf(state, m))
    },
    /** The part of a member's build in the bound of a team, times `value`. */
    shareOf(state: SetState, m: number) {
      const { score, power } = separableOf(state).members[m]
      return (outputs: ArrayLike<number>) => score(outputs) ** power
    },
  }
}
