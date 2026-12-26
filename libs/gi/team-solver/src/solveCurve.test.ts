import type { OptNode } from '@genshin-optimizer/gi/wr'
import { sum } from '@genshin-optimizer/gi/wr'
import { hostedWorker } from './hostedWorker.test-util.js'
import type { Team, TeamProblem } from './problem.js'
import { randomProblem } from './randomProblem.test-util.js'
import {
  solveTeamCurve,
  type TeamCurve,
  type TeamCurveOptions,
} from './solveCurve.js'
import { solveTeam } from './solveTeam.js'

type Values = { objective: number; stat: number }

/** A random team with two targets and all its teams, or undefined. */
function setup(seed: number, memberCount = 2, constrained = false) {
  const {
    problem: base,
    teams,
    valuesOf,
    next,
  } = randomProblem(seed * 7919, memberCount, 3)
  if (base.targets.length < 2) return undefined
  let all = [...teams()].map(
    ([objective, stat]): Values => ({
      objective,
      stat,
    })
  )
  if (!all.length) return undefined
  const [objective, stat] = base.targets
  const problem: TeamProblem = { ...base, targets: [objective], minima: [] }
  if (constrained) {
    const { objective: a, stat: b } = all[Math.floor(next() * all.length)]
    problem.targets = [objective, sum(objective, stat) as OptNode]
    problem.minima = [a + b]
    all = all.filter((team) => team.objective + team.stat >= a + b)
  }
  const verify = (team: Team) => {
    const [objective, stat] = valuesOf(team)
    return {
      objective,
      stat,
      constraints: constrained ? [objective + stat] : [],
    }
  }
  return { problem, stat, verify, all }
}

/** By trying every team: the highest objective with at least so much. */
const exhaustive = (all: readonly Values[], minimum: number) =>
  Math.max(
    ...all
      .filter(({ stat }) => stat >= minimum - 1e-9 * Math.abs(minimum))
      .map(({ objective }) => objective)
  )

const createWorker = () => hostedWorker()

async function solve(
  { problem, stat, verify }: NonNullable<ReturnType<typeof setup>>,
  options: Partial<TeamCurveOptions> = {}
) {
  let team: Team | undefined
  for await (const { best } of solveTeam(problem, { verify, createWorker }))
    team = best?.team
  const curves: TeamCurve[] = []
  for await (const curve of solveTeamCurve(problem, stat, {
    verify,
    createWorker,
    best: { team: team!, proven: true },
    ...options,
  }))
    curves.push(curve)
  return { from: verify(team!).stat, curves, last: curves.at(-1)! }
}

describe('the curve of a team', () => {
  it.each([
    ['two members', 2, false, 24],
    ['two members with a minimum', 2, true, 16],
    ['three members', 3, false, 4],
  ])(
    'has the points of an exhaustive search for %s',
    async (_, memberCount, constrained, seeds) => {
      const steps = 6
      let curved = 0
      for (let seed = 1; seed <= seeds; seed++) {
        const team = setup(seed, memberCount, constrained)
        if (!team) continue
        const { all } = team
        const { from, last } = await solve(team, { steps })
        const { points } = last
        expect(last.done).toBe(last.total)
        expect(last.maximumProven).toBe(true)

        // every point is the best of all teams with its stat
        for (const { value, proven } of points) {
          expect(proven).toBe(true)
          expect(value.objective).toBeCloseTo(exhaustive(all, value.stat), 6)
        }
        // so is what the curve shows for every value that was asked for
        const to = Math.max(...all.map(({ stat }) => stat))
        for (let i = 0; i <= steps; i++) {
          const minimum = from + ((to - from) * i) / steps
          const shown = points.find(
            ({ value }) => value.stat >= minimum - 1e-9 * Math.abs(minimum)
          )!
          expect(shown.value.objective).toBeCloseTo(exhaustive(all, minimum), 6)
        }
        points.slice(1).forEach(({ value }, i) => {
          expect(value.stat).toBeGreaterThan(points[i].value.stat)
          expect(value.objective).toBeLessThan(points[i].value.objective)
        })
        if (points.length > 2) curved++
      }
      expect(curved).toBeGreaterThan(seeds / 8)
    },
    120_000
  )

  const curved = setup(findCurved())!

  it('does not search again for what is known', async () => {
    let searches = 0
    const { last } = await solve(curved, {
      steps: 200,
      threads: 1,
      createWorker: () => {
        searches++
        return createWorker()
      },
    })
    expect(last.done).toBe(200)
    expect(searches).toBeLessThan(100)
  })

  it('keeps its points when stopped', async () => {
    const controller = new AbortController()
    const { problem, stat, verify } = curved
    const { last } = await solve(curved)
    const curves: TeamCurve[] = []
    for await (const curve of solveTeamCurve(problem, stat, {
      verify,
      createWorker,
      best: { team: last.points[0].team, proven: true },
      signal: controller.signal,
    })) {
      curves.push(curve)
      if (curve.done === 1) controller.abort()
    }
    expect(curves.at(-1)!.points.length).toBeGreaterThan(1)
    expect(curves.at(-1)!.done).toBeLessThan(curves.at(-1)!.total)
  })

  it('says which points are not proven', async () => {
    const { last } = await solve(curved, {
      quietMs: 20,
      createWorker: () =>
        hostedWorker((reply) =>
          reply.reply === 'frontsDone' ? { ...reply, proven: false } : reply
        ),
    })
    expect(last.maximumProven).toBe(false)
    expect(last.points[0].proven).toBe(true)
    expect(last.points.at(-1)!.proven).toBe(false)
  })

  it('is one point where the best team has the most of the stat', async () => {
    const { problem, verify } = curved
    const { last } = await solve({
      ...curved,
      stat: problem.targets[0],
      verify: (team) => {
        const value = verify(team)
        return { ...value, stat: value.objective }
      },
    })
    expect(last).toMatchObject({ done: 0, total: 0, maximumProven: true })
    expect(last.points).toHaveLength(1)
  })
})

/** A seed whose teams trade the objective for the stat at several points. */
function findCurved() {
  for (let seed = 1; ; seed++) {
    const team = setup(seed)
    if (!team) continue
    let kinks = 0
    let highest = Number.NEGATIVE_INFINITY
    for (const { objective } of team.all.sort((a, b) => b.stat - a.stat))
      if (objective > highest) {
        highest = objective
        kinks++
      }
    if (kinks > 5) return seed
  }
}
