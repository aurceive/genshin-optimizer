import type { OptNode } from '@genshin-optimizer/gi/wr'

/**
 * A team to find: builds for all members at once from one inventory, with the
 * highest value of the first target, while the others reach their minima.
 * Plain data, so that it can be sent to a worker.
 */
export type TeamProblem = {
  /**
   * The objective, then the constrained targets, folded by `optimize` until
   * they read nothing but the inputs, by their keys.
   */
  targets: OptNode[]
  /** The least allowed value of `targets[i + 1]`. */
  minima: number[]
  /** What the targets read: sums over the artifacts of one member. */
  inputs: TeamInput[]
  members: TeamMember[]
}

export type TeamInput = {
  /** `path[1]` of the `dyn` reads that stand for this input. */
  key: string
  member: number
  /** The set whose pieces the input counts; other inputs are stats. */
  set?: string
}

export type TeamMember = {
  /** The artifacts to choose from, by slot. */
  slots: TeamArtifact[][]
  /** Without rules, every combination of sets is allowed. */
  rules?: SetRules
}

export type TeamArtifact = {
  id: string
  set: string
  /** What the artifact adds to the inputs, by their index. */
  values: [input: number, value: number][]
}

/** The allowed numbers of pieces; any number of a set that is not listed. */
export type SetRules = {
  sets: Record<string, number[]>
  /** Of pieces without a second one of their set. */
  rainbow: number[]
}

/** A team: the artifacts' IDs by member and slot. */
export type Team = string[][]

/** The values of the targets for a team. */
export type TeamValue = { objective: number; constraints: number[] }

/** Whether a build of pieces of these sets obeys the rules. */
export function setsAllowed(
  rules: SetRules | undefined,
  sets: readonly string[]
): boolean {
  if (!rules) return true
  const counts = new Map<string, number>()
  for (const set of sets) counts.set(set, (counts.get(set) ?? 0) + 1)
  const singles = [...counts.values()].filter((count) => count === 1).length
  return (
    rules.rainbow.includes(singles) &&
    Object.entries(rules.sets).every(([set, allowed]) =>
      allowed.includes(counts.get(set) ?? 0)
    )
  )
}

/** Room for rounding where a target is compared with its minimum. */
const ROUNDING = 1e-12

export const reachesMinima = (
  constraints: ArrayLike<number>,
  minima: readonly number[]
) =>
  minima.every(
    (minimum, i) =>
      constraints[i] >= minimum - ROUNDING * Math.max(1, Math.abs(minimum))
  )
