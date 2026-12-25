import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamEvaluator, type TeamAssignment } from './evaluator'

export const TEAM_PROBLEM_FORMAT = 'go-team-problem'

/**
 * A self-contained team optimization problem: the database snapshot, the
 * team, its objective and constraints, and the value of the current builds
 * as a reference. Loading it reproduces the search inputs exactly.
 */
export type TeamProblem = {
  format: typeof TEAM_PROBLEM_FORMAT
  version: 1
  exportedAt: string
  teamId: string
  teamName: string
  members: { teamCharId: string; characterKey: string }[]
  objective: TeamTargetSpec
  constraints: { target: TeamTargetSpec; minimum: number }[]
  /** The least level that the main stats count as. */
  assumedLevel?: number
  /** Current builds and their value, or why they are not a valid team. */
  current: {
    assignment: TeamAssignment
    violations: string[]
    evaluation?: { objective: number; constraints: number[] }
  }
  /** GOOD export of the whole database (without saved searches). */
  database: ReturnType<ArtCharDatabase['exportGOOD']>
}

export function exportTeamProblem(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[],
  assumedLevel?: number
): TeamProblem {
  const team = database.teams.get(teamId)
  if (!team) throw new Error('Missing team')
  const evaluator = createTeamEvaluator(
    database,
    teamId,
    objective,
    constraints,
    assumedLevel
  )
  const assignment = evaluator.initial
  const violations = evaluator.check(assignment)
  const good = database.exportGOOD()
  delete good['teamOptResults']
  return {
    format: TEAM_PROBLEM_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    teamId,
    teamName: team.name,
    members: evaluator.members,
    objective,
    constraints,
    ...(assumedLevel && { assumedLevel }),
    current: {
      assignment,
      violations,
      evaluation: violations.length
        ? undefined
        : evaluator.evaluate(assignment),
    },
    database: good,
  }
}

/** Reopen an exported problem in a fresh in-memory database. */
export function loadTeamProblem(input: unknown): {
  problem: TeamProblem
  database: ArtCharDatabase
} {
  const problem = input as TeamProblem
  if (
    !problem ||
    typeof problem !== 'object' ||
    problem.format !== TEAM_PROBLEM_FORMAT ||
    problem.version !== 1
  )
    throw new Error('Not a team problem export')
  const database = new ArtCharDatabase(1, new SandboxStorage({}))
  const imported = database.importGOOD(problem.database, false, false, true)
  if (
    imported.characters.invalid.length ||
    imported.weapons.invalid.length ||
    imported.artifacts.invalid.length
  )
    throw new Error('The problem database did not import cleanly')
  if (!database.teams.get(problem.teamId))
    throw new Error(`The problem team ${problem.teamId} is missing`)
  return { problem, database }
}

/** File name for a downloaded problem. */
export function teamProblemFileName(problem: TeamProblem): string {
  const name = problem.teamName.replace(/[^\p{L}\p{N}_-]+/gu, '_') || 'team'
  return `team-problem_${name}_${problem.exportedAt.replace(/[:.]/g, '-')}.json`
}
