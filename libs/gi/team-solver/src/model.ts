import type { OptNode } from '@genshin-optimizer/gi/wr'
import { BOUND_TOLERANCE, compileIntervalTargets } from './bounds.js'
import { compileTargets } from './compile.js'
import { inputDirections } from './monotonicity.js'
import { setsAllowed, type TeamProblem } from './problem.js'
import { simplifyTargets } from './simplify.js'

const SLOTS = 5
const ANY_COUNT: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5])

/** A problem with everything the searches ask about it. */
export type TeamModel = {
  /** Candidates per member and slot; a search never leaves these pools. */
  pools: readonly (readonly (readonly string[])[])[]
  /** What an artifact adds to the inputs, one number for each. */
  contribution: (member: number, slot: number, id: string) => Float64Array
  set: (id: string) => string
  /** Set rules of a member: allowed counts per set and of single pieces. */
  setRules: (member: number) => {
    allowed: (set: string) => ReadonlySet<number>
    rainbow: ReadonlySet<number>
  }
  /** Is a complete build with these sets allowed? */
  setsAllowed: (member: number, sets: readonly string[]) => boolean
  /** Of the problem, without what cancels out. */
  targets: readonly OptNode[]
  keys: readonly string[]
  /** The member an input belongs to. */
  memberOf: (key: string) => number
  /** Output 0 is the objective, output k + 1 the k-th constraint. */
  evaluate: (inputs: Float64Array) => ArrayLike<number>
  /** Interval enclosure; out[2r] / out[2r + 1] bound output r. */
  intervals: (lo: Float64Array, hi: Float64Array) => ArrayLike<number>
  minima: readonly number[]
  inputCount: number
  /** Set-count inputs of a member and the counts its rules allow. */
  countInputs: (member: number) => readonly {
    input: number
    set: string
    allowed: ReadonlySet<number>
  }[]
  /**
   * Per input: 0 — unread, 1 / -1 — every target is nondecreasing /
   * nonincreasing on all reachable inputs, 2 — unknown.
   */
  directions: Int8Array
  /**
   * Artifacts of a slot may only stand in for others of their group: any
   * artifact, or one of the same set for a member with set rules.
   */
  group: (member: number, id: string) => string
  /**
   * Whether every set-count input is only compared with 2 and 4, so that all
   * counts of a class 0-1, 2-3, 4-5 give the same targets.
   */
  thresholdCounts: boolean
}

export function createTeamModel(problem: TeamProblem): TeamModel {
  const { inputs, members, minima } = problem
  const inputCount = inputs.length
  const keys = inputs.map(({ key }) => key)
  const keyIndex = new Map(keys.map((key, i) => [key, i]))
  const setById = new Map<string, string>()
  const contributions = members.map(({ slots }) =>
    slots.map(
      (artifacts) =>
        new Map(
          artifacts.map(({ id, set, values }) => {
            setById.set(id, set)
            const vector = new Float64Array(inputCount)
            for (const [input, value] of values) vector[input] += value
            return [id, vector]
          })
        )
    )
  )
  const { lo, hi } = reachableInputs(problem)
  const targets = simplifyTargets(problem.targets, (key) => {
    const k = keyIndex.get(key)!
    return [lo[k], hi[k]]
  })
  const rules = members.map(({ rules }) => {
    const sets = new Map(
      Object.entries(rules?.sets ?? {}).map(([set, counts]) => [
        set,
        new Set(counts),
      ])
    )
    return {
      allowed: (set: string) => sets.get(set) ?? ANY_COUNT,
      rainbow: rules ? new Set(rules.rainbow) : ANY_COUNT,
    }
  })
  const set = (id: string) => {
    const set = setById.get(id)
    if (set === undefined) throw new Error(`Unknown artifact ${id}`)
    return set
  }
  const countInputs = members.map((_, member) =>
    inputs.flatMap((input, i) =>
      input.member === member && input.set !== undefined
        ? [
            {
              input: i,
              set: input.set,
              allowed: rules[member].allowed(input.set),
            },
          ]
        : []
    )
  )
  return {
    pools: members.map(({ slots }) =>
      slots.map((artifacts) => artifacts.map(({ id }) => id))
    ),
    contribution: (member, slot, id) => {
      const vector = contributions[member][slot].get(id)
      if (!vector) throw new Error(`Unknown artifact ${id}`)
      return vector
    },
    set,
    setRules: (member) => rules[member],
    setsAllowed: (member, sets) =>
      sets.length === SLOTS && setsAllowed(members[member].rules, sets),
    targets,
    keys,
    memberOf: (key) => inputs[keyIndex.get(key)!].member,
    evaluate: compileTargets(targets, keyIndex),
    intervals: compileIntervalTargets(targets, keyIndex),
    minima,
    inputCount,
    countInputs: (member) => countInputs[member],
    directions: inputDirections(targets, keys, lo, hi),
    group: (member, id) => (members[member].rules ? set(id) : ''),
    thresholdCounts: countsOnlyAtThresholds(
      targets,
      new Set(inputs.flatMap(({ key, set }) => (set === undefined ? [] : key)))
    ),
  }
}

/** The box of everything that is reachable at all. */
function reachableInputs({ inputs, members }: TeamProblem) {
  const lo = new Float64Array(inputs.length)
  const hi = new Float64Array(inputs.length)
  for (const { slots } of members)
    for (const artifacts of slots) {
      if (!artifacts.length) continue
      const least = new Float64Array(inputs.length).fill(
        Number.POSITIVE_INFINITY
      )
      const most = new Float64Array(inputs.length).fill(
        Number.NEGATIVE_INFINITY
      )
      const vector = new Float64Array(inputs.length)
      for (const { values } of artifacts) {
        vector.fill(0)
        for (const [input, value] of values) vector[input] += value
        for (let k = 0; k < vector.length; k++) {
          if (vector[k] < least[k]) least[k] = vector[k]
          if (vector[k] > most[k]) most[k] = vector[k]
        }
      }
      for (let k = 0; k < lo.length; k++) {
        lo[k] += least[k]
        hi[k] += most[k]
      }
    }
  return { lo, hi }
}

/** The minima, by their index, that not every combination of builds reaches. */
export function openMinima(problem: TeamProblem): number[] {
  const { targets, inputs, minima } = problem
  if (!minima.length) return []
  const { lo, hi } = reachableInputs(problem)
  const bounds = compileIntervalTargets(
    targets.slice(1),
    new Map(inputs.map(({ key }, i) => [key, i]))
  )(lo, hi)
  return minima.flatMap((minimum, i) =>
    bounds[2 * i] >= minimum + BOUND_TOLERANCE * Math.abs(minimum) ? [] : [i]
  )
}

/** Whether the targets only ask if these inputs are at least 2 or 4. */
function countsOnlyAtThresholds(
  targets: readonly OptNode[],
  counts: ReadonlySet<string>
): boolean {
  const isCount = (node: OptNode) =>
    node.operation === 'read' && counts.has(node.path[1])
  const seen = new Set<OptNode>()
  function check(node: OptNode): boolean {
    if (seen.has(node)) return true
    seen.add(node)
    return (node.operands as OptNode[]).every((operand, i) => {
      if (!isCount(operand)) return check(operand)
      const at = node.operands[1] as OptNode
      return (
        node.operation === 'threshold' &&
        i === 0 &&
        at.operation === 'const' &&
        (at.value === 2 || at.value === 4)
      )
    })
  }
  return targets.every((target) => !isCount(target) && check(target))
}

/** Teams tried to see whether a target has a value at all. */
const SAMPLES = 20

/** Whether a target is a number for any of a few arbitrary builds. */
export function hasValue(problem: TeamProblem, target: number): boolean {
  const evaluate = compileTargets(
    [problem.targets[target]],
    new Map(problem.inputs.map(({ key }, i) => [key, i]))
  )
  for (let sample = 0; sample < SAMPLES; sample++) {
    const inputs = new Float64Array(problem.inputs.length)
    for (const { slots } of problem.members)
      for (const artifacts of slots) {
        const i = Math.floor((sample * artifacts.length) / SAMPLES)
        for (const [input, value] of artifacts[i]?.values ?? [])
          inputs[input] += value
      }
    if (Number.isFinite(evaluate(inputs)[0])) return true
  }
  return false
}
