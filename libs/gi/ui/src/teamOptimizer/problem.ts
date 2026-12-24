import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  TeamConstraint,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import type { Team, TeamProblem } from '@genshin-optimizer/gi/team-solver'
import { hasValue } from '@genshin-optimizer/gi/team-solver'
import { forEachNodes } from '@genshin-optimizer/gi/wr'
import { artifactInputs, compileTeamTargets } from './compile'
import { createTeamEvaluator, type TeamAssignment } from './evaluator'

/** A target that is not a number in this team, whatever the artifacts. */
export class TeamTargetValueError extends Error {
  constructor(readonly target: TeamTargetSpec) {
    super(
      `${'expression' in target ? target.expression : target.customTarget} has no value in this team`
    )
    this.name = 'TeamTargetValueError'
  }
}

/** The search for a team's builds as numbers, for `solveTeam`. */
export function createTeamProblem(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: readonly TeamConstraint[]
) {
  const evaluator = createTeamEvaluator(
    database,
    teamId,
    objective,
    constraints
  )
  const { members, domains, setRules } = evaluator
  const toAssignment = (team: Team): TeamAssignment =>
    Object.fromEntries(
      members.map(({ teamCharId }, i) => [teamCharId, [...team[i]]])
    )
  const toTeam = (assignment: TeamAssignment): Team =>
    members.map(({ teamCharId }) => assignment[teamCharId])

  evaluator.checkTargets()
  const specs = [objective, ...constraints.map(({ target }) => target)]
  const targets = compileTeamTargets(database, teamId, specs)
  const keys = new Set<string>()
  forEachNodes(
    targets,
    (node) => {
      if (node.operation === 'read') keys.add(node.path[1])
    },
    () => {}
  )
  const inputs = [...keys].map((key) => {
    const [teamCharId, kind, name] = JSON.parse(key)
    return {
      key,
      member: members.findIndex((member) => member.teamCharId === teamCharId),
      ...(kind === 'artSet' && { set: name as string }),
    }
  })
  const inputIndex = new Map(inputs.map(({ key }, i) => [key, i]))
  const problem: TeamProblem = {
    targets,
    minima: constraints.map(({ minimum }) => minimum),
    inputs,
    members: members.map(({ teamCharId }) => {
      const rules = setRules[teamCharId]
      return {
        slots: allArtifactSlotKeys.map((slot) =>
          domains[teamCharId][slot].map((artifact) => ({
            id: artifact.id,
            set: artifact.setKey,
            values: artifactInputs(teamCharId, artifact).flatMap(
              ([key, value]): [number, number][] => {
                const input = inputIndex.get(key)
                return input !== undefined && value ? [[input, value]] : []
              }
            ),
          }))
        ),
        ...(rules && { rules }),
      }
    }),
  }
  if (problem.members.every(({ slots }) => slots.every((s) => s.length))) {
    const failed = specs.findIndex((_, i) => !hasValue(problem, i))
    if (failed >= 0) throw new TeamTargetValueError(specs[failed])
  }
  return { problem, evaluator, toAssignment, toTeam }
}
