import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  SearchStage,
  Team,
  TeamCurve,
  TeamSearchOptions,
  TeamSearchStatus,
  TeamValue,
} from '@genshin-optimizer/gi/team-solver'
import { solveTeam, solveTeamCurve } from '@genshin-optimizer/gi/team-solver'
import { evaluateCurrentTeamTarget } from './currentTarget'
import type { TeamAssignment } from './evaluator'
import { createTeamProblem } from './problem'

export type TeamSearchProgress = {
  status: TeamSearchStatus
  /** `stat`: the value of the plotted target. */
  best?: { assignment: TeamAssignment; value: TeamValue; stat?: number }
  /**
   * The objective and the plotted target with the builds that the team uses
   * now; null if they have no value. Comes with some event early on and stays.
   */
  current?: { objective: number; stat?: number } | null
  /** What the search is doing; the member is a `teamCharId`. */
  stage?: Omit<SearchStage, 'member'> & { member?: string }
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

export type TeamSearchSpec = {
  objective: TeamTargetSpec
  constraints: readonly TeamConstraint[]
  /** The least level that the main stats count as. */
  assumedLevel?: number
  plot?: TeamTargetSpec
}

/** A database without its saved searches, which another thread can be sent. */
export type TeamSearchDatabase = {
  index: ArtCharDatabase['dbIndex']
  good: ReturnType<ArtCharDatabase['exportGOOD']>
}

/**
 * Searches for the builds of a team with the highest objective that reach every
 * minimum, until they are proven to be the best or the search is stopped. The
 * search keeps to the database as it was exported. With `plot`, it goes on after the best team with the best ones for more and more of
 * that target; `status` and `best` stay as they are then.
 */
export async function* searchTeam(
  database: TeamSearchDatabase,
  teamId: string,
  config: TeamSearchSpec,
  options: Pick<TeamSearchOptions, 'threads' | 'signal' | 'createWorker'>
): AsyncGenerator<TeamSearchProgress, void> {
  const copy = openSearchDatabase(database)
  const { problem, evaluator, toAssignment, verify, curve } = createTeamProblem(
    copy,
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
  let current: TeamSearchProgress['current']
  for await (const { best, stage, ...event } of solveTeam(problem, {
    ...options,
    verify,
  })) {
    last = {
      ...event,
      ...(best && { best: resultOf(best.team) }),
      ...(current !== undefined && { current }),
      ...(stage && {
        stage: {
          ...stage,
          member:
            stage.member === undefined
              ? undefined
              : evaluator.members[stage.member].teamCharId,
        },
      }),
    }
    yield last
    // after the first event, when the threads have something to do
    if (current === undefined && event.status === 'running')
      current = valueOfCurrent()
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
      const { assignment, value, plotted } = evaluated(team)
      const stat = config.plot && { stat: plotted }
      result = { team, best: { assignment, value, ...stat } }
    }
    return result.best
  }
  function valueOfCurrent() {
    const value = (target: TeamTargetSpec) =>
      evaluateCurrentTeamTarget(
        copy,
        teamId,
        target,
        undefined,
        config.assumedLevel
      )
    try {
      return {
        objective: value(config.objective),
        ...(config.plot && { stat: value(config.plot) }),
      }
    } catch {
      // a member has no complete build
      return null
    }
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

export function exportSearchDatabase(
  database: ArtCharDatabase
): TeamSearchDatabase {
  const good = database.exportGOOD()
  delete good['teamOptResults']
  return { index: database.dbIndex, good }
}

export function openSearchDatabase({
  index,
  good,
}: TeamSearchDatabase): ArtCharDatabase {
  const copy = new ArtCharDatabase(index, new SandboxStorage({}))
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
