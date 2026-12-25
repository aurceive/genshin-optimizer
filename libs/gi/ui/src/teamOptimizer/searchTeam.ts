import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  Team,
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
  config: {
    objective: TeamTargetSpec
    constraints: readonly TeamConstraint[]
    /** The least level that the main stats count as. */
    assumedLevel?: number
  },
  options: Pick<TeamSearchOptions, 'threads' | 'signal' | 'createWorker'> = {}
): AsyncGenerator<TeamSearchProgress, void> {
  const { problem, evaluator, toAssignment, verify } = createTeamProblem(
    copyOf(database),
    teamId,
    config.objective,
    config.constraints,
    config.assumedLevel
  )
  let result:
    | { team: Team; best: NonNullable<TeamSearchProgress['best']> }
    | undefined
  for await (const { best, ...event } of solveTeam(problem, {
    ...options,
    verify,
  }))
    yield { ...event, ...(best && { best: resultOf(best.team) }) }

  /** The same object as long as the team is the same. */
  function resultOf(team: Team) {
    if (result?.team !== team) {
      const assignment = toAssignment(team)
      const { objective, constraints } = evaluator.evaluate(assignment)
      const best = { assignment, value: { objective, constraints } }
      result = { team, best }
    }
    return result.best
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
