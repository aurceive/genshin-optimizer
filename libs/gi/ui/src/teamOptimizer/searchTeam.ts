import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  Team,
  TeamCurve,
  TeamSearchOptions,
  TeamSearchStatus,
  TeamValue,
} from '@genshin-optimizer/gi/team-solver'
import { solveTeam, solveTeamCurve } from '@genshin-optimizer/gi/team-solver'
import type { TeamAssignment } from './evaluator'
import { createTeamProblem } from './problem'

export type TeamSearchProgress = {
  status: TeamSearchStatus
  best?: { assignment: TeamAssignment; value: TeamValue }
  /** No team exceeds this value of the objective. */
  limit?: number
  /** The objective against the plotted target, once there is a best team. */
  curve?: TeamSearchCurve
}

export type TeamSearchCurve = Omit<TeamCurve, 'points'> & {
  points: TeamSearchCurvePoint[]
}
export type TeamSearchCurvePoint = {
  assignment: TeamAssignment
  value: TeamValue
  /** The value of the plotted target. */
  stat: number
  /** No team with at least this stat has a higher objective. */
  proven: boolean
}

/**
 * Searches for the builds of a team with the highest objective that reach every
 * minimum, until they are proven to be the best or the search is stopped. The
 * search keeps to the database as it is now, whatever changes meanwhile. With
 * `plot`, it goes on after the best team with the best ones for more and more of
 * that target; `status` and `best` stay as they are then.
 */
export async function* searchTeam(
  database: ArtCharDatabase,
  teamId: string,
  config: {
    objective: TeamTargetSpec
    constraints: readonly TeamConstraint[]
    /** The least level that the main stats count as. */
    assumedLevel?: number
    plot?: TeamTargetSpec
  },
  options: Pick<TeamSearchOptions, 'threads' | 'signal' | 'createWorker'> = {}
): AsyncGenerator<TeamSearchProgress, void> {
  const { problem, evaluator, toAssignment, verify, curve } = createTeamProblem(
    copyOf(database),
    teamId,
    config.objective,
    config.constraints,
    config.assumedLevel,
    config.plot
  )
  let result:
    | { team: Team; best: NonNullable<TeamSearchProgress['best']> }
    | undefined
  let last: TeamSearchProgress | undefined
  for await (const { best, ...event } of solveTeam(problem, {
    ...options,
    verify,
  })) {
    last = { ...event, ...(best && { best: resultOf(best.team) }) }
    yield last
  }
  if (!curve || !result || !last || last.status === 'stopped') return
  const points = new Map<Team, Omit<TeamSearchCurvePoint, 'proven'>>()
  for await (const event of solveTeamCurve(problem, curve.stat, {
    ...options,
    verify: curve.verify,
    best: { team: result.team, proven: last.status === 'proven' },
  }))
    yield {
      ...last,
      curve: {
        ...event,
        points: event.points.map(({ team, proven }) => ({
          ...pointOf(team),
          proven,
        })),
      },
    }

  function pointOf(team: Team) {
    let point = points.get(team)
    if (!point) {
      const { assignment, value, plotted } = evaluated(team)
      point = { assignment, value, stat: plotted }
      points.set(team, point)
    }
    return point
  }

  /** The same object as long as the team is the same. */
  function resultOf(team: Team) {
    if (result?.team !== team) {
      const { assignment, value } = evaluated(team)
      result = { team, best: { assignment, value } }
    }
    return result.best
  }
  function evaluated(team: Team) {
    const assignment = toAssignment(team)
    const { objective, constraints: all } = evaluator.evaluate(assignment)
    const count = config.constraints.length
    const constraints = all.slice(0, count)
    return {
      assignment,
      value: { objective, constraints },
      plotted: all[count],
    }
  }
}

function copyOf(database: ArtCharDatabase): ArtCharDatabase {
  const good = database.exportGOOD()
  delete good['teamOptResults']
  const copy = new ArtCharDatabase(database.dbIndex, new SandboxStorage({}))
  const { characters, weapons, artifacts } = copy.importGOOD(
    good,
    false,
    false,
    true
  )
  if (
    characters.invalid.length ||
    weapons.invalid.length ||
    artifacts.invalid.length
  )
    throw new Error('The database could not be copied for the search')
  return copy
}
