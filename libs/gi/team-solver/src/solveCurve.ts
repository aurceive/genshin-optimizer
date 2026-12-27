import type { OptNode } from '@genshin-optimizer/gi/wr'
import { BOUND_TOLERANCE } from './bounds.js'
import type { Team, TeamProblem, TeamValue } from './problem.js'
import {
  solveTeam,
  type TeamSearchEvent,
  type TeamSearchOptions,
} from './solveTeam.js'

/** `stat` is the value of the target that the objective is plotted against. */
export type TeamCurveValue = TeamValue & { stat: number }

export type TeamCurvePoint = {
  team: Team
  value: TeamCurveValue
  /** No team with at least this stat has a higher objective. */
  proven: boolean
}

export type TeamCurve = {
  /** By rising stat and falling objective; no point beats another in both. */
  points: TeamCurvePoint[]
  /** Values of the stat that are settled, of all that will be; then it ends. */
  done: number
  total: number
  /** Whether no team has more of the stat than the last point. */
  maximumProven: boolean
}

export type TeamCurveOptions = Omit<TeamSearchOptions, 'verify' | 'known'> & {
  /** As for `solveTeam`, with the stat. */
  verify: (team: Team) => TeamCurveValue | undefined
  /** The best team of the problem, where the curve starts. */
  best: { team: Team; proven: boolean }
  /** Into how many equal steps the range of the stat is divided. */
  steps?: number
}

export const CURVE_STEPS = 16

/**
 * The highest objective among the teams with at least so much of a stat, for
 * evenly spaced values of the stat: from that of the best team, below which the
 * answer stays the same, to the most that any team has.
 *
 * A search for the best team drops everything below its record, so weaker teams
 * with more of the stat cannot be collected on the way. Every value is a search
 * of its own, with the value as one more minimum. The searches help each other:
 *
 * - the best known team that has enough of the stat is the record to start with;
 * - a proven objective for less of the stat is a limit for more of it. Where a
 *   known team reaches that limit, there is nothing left to search.
 *
 * Values in the middle of the largest gap come first, so that the curve has its
 * shape early. Stopping ends the curve with the points it has.
 */
export async function* solveTeamCurve(
  problem: TeamProblem,
  stat: OptNode,
  { best, verify, steps = CURVE_STEPS, ...options }: TeamCurveOptions
): AsyncGenerator<TeamCurve, void> {
  /** Teams that are the best known ones with at least `minimum` of the stat. */
  const settled: (TeamCurvePoint & { minimum: number })[] = []
  const known: { team: Team; value: TeamCurveValue }[] = []
  function remember(team: Team) {
    const value = verify(team)
    if (!value) throw new Error('A team of the curve is not allowed')
    const entry = { team, value }
    known.push(entry)
    return entry
  }
  const first = remember(best.team)
  let from = first.value.stat
  settled.push({ ...first, proven: best.proven, minimum: from })

  let done = 0
  let total = steps
  let maximumProven = false
  const curve = (): TeamCurve => ({
    points: frontier(settled),
    done,
    total,
    maximumProven,
  })
  yield curve()

  const [objective, ...constraints] = problem.targets
  const most = await lastOf(
    solveTeam(
      { ...problem, targets: [stat, ...constraints] },
      {
        ...options,
        known: best.team,
        verify: (team) => {
          const value = verify(team)
          return value && { ...value, objective: value.stat }
        },
      }
    )
  )
  if (most.status === 'stopped' || !most.best) return
  maximumProven = most.status === 'proven'
  const to = remember(most.best.team).value.stat
  if (!(to > from)) {
    total = 0
    yield curve()
    return
  }

  /** Whether the team is as good as the best one but for rounding. */
  const isBest = ({ value: { objective } }: (typeof known)[number]) =>
    objective >=
    first.value.objective - BOUND_TOLERANCE * Math.abs(first.value.objective)
  const order = spread(steps)
  while (done < order.length) {
    const step = order[done]
    // the end exactly, so that rounding does not put it out of reach
    const minimum = step === steps ? to : from + ((to - from) * step) / steps
    const start = known
      .filter(({ value }) => value.stat >= minimum)
      .reduce((a, b) => (b.value.objective > a.value.objective ? b : a))
    const limit = Math.min(
      ...settled
        .filter((point) => point.proven && point.minimum <= minimum)
        .map(({ value }) => value.objective)
    )
    if (start.value.objective >= limit)
      settled.push({ ...start, proven: true, minimum })
    else {
      const { status, best } = await lastOf(
        solveTeam(
          {
            ...problem,
            targets: [objective, ...constraints, stat],
            minima: [...problem.minima, minimum],
          },
          {
            ...options,
            known: start.team,
            verify: (team) => {
              const value = verify(team)
              return (
                value && {
                  objective: value.objective,
                  constraints: [...value.constraints, value.stat],
                }
              )
            },
          }
        )
      )
      if (status === 'stopped' || !best) return
      const proven = status === 'proven'
      settled.push({ ...remember(best.team), proven, minimum })
    }
    done++
    // Of teams as good as the best one, any may have been the first. The curve
    // only starts at the one with the most of the stat: the steps go there.
    const tied = Math.max(
      ...known.filter(isBest).map(({ value }) => value.stat)
    )
    if (tied > from && tied < to) {
      from = tied
      done = 0
    }
    yield curve()
  }
}

/** 1 to `steps`: the last one first, then always the middle of a gap. */
function spread(steps: number): number[] {
  const order = [steps]
  const gaps: [number, number][] = [[0, steps]]
  for (const [lo, hi] of gaps) {
    if (hi - lo < 2) continue
    const middle = (lo + hi) >> 1
    order.push(middle)
    gaps.push([lo, middle], [middle, hi])
  }
  return order
}

/** The points that no other one beats, by rising stat. */
function frontier(points: readonly TeamCurvePoint[]): TeamCurvePoint[] {
  const sorted = [...points].sort(
    (a, b) =>
      b.value.stat - a.value.stat ||
      b.value.objective - a.value.objective ||
      Number(b.proven) - Number(a.proven)
  )
  const kept: TeamCurvePoint[] = []
  for (const { team, value, proven } of sorted)
    if (!kept.length || value.objective > kept[0].value.objective)
      kept.unshift({ team, value, proven })
  return kept
}

async function lastOf(events: AsyncIterable<TeamSearchEvent>) {
  let last: TeamSearchEvent | undefined
  for await (const event of events) last = event
  return last!
}
