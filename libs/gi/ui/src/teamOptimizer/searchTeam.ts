import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  TeamSearchOptions,
  TeamSearchStatus,
  TeamValue,
} from '@genshin-optimizer/gi/team-solver'
import { solveTeam } from '@genshin-optimizer/gi/team-solver'
import type { TeamAssignment } from './evaluator'
import { createTeamProblem } from './problem'

export type TeamSearchProgress = {
  status: TeamSearchStatus
  best?: { assignment: TeamAssignment; value: TeamValue }
  /** No team exceeds this value of the objective. */
  limit?: number
}

/**
 * Searches for the builds of a team with the highest objective that reach every
 * minimum, until they are proven to be the best or the search is stopped. The
 * search keeps to the database as it is now, whatever changes meanwhile.
 */
export async function* searchTeam(
  database: ArtCharDatabase,
  teamId: string,
  config: { objective: TeamTargetSpec; constraints: readonly TeamConstraint[] },
  options: Pick<TeamSearchOptions, 'threads' | 'signal' | 'createWorker'> & {
    /** Builds to beat, e.g. of an earlier search. */
    start?: TeamAssignment
  } = {}
): AsyncGenerator<TeamSearchProgress, void> {
  const { start, ...rest } = options
  const { problem, evaluator, toAssignment, toTeam } = createTeamProblem(
    copyOf(database),
    teamId,
    config.objective,
    config.constraints
  )
  for await (const { best, ...event } of solveTeam(problem, {
    ...rest,
    ...(start && !evaluator.check(start).length && { start: toTeam(start) }),
    verify: (team) => {
      const assignment = toAssignment(team)
      return evaluator.check(assignment).length
        ? undefined
        : evaluator.evaluate(assignment)
    },
  }))
    yield {
      ...event,
      ...(best && {
        best: { assignment: toAssignment(best.team), value: best.value },
      }),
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
