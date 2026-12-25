import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  TeamConstraint,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import type {
  Team,
  TeamProblem,
  TeamValue,
} from '@genshin-optimizer/gi/team-solver'
import { hasValue, openMinima } from '@genshin-optimizer/gi/team-solver'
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

/**
 * The search for a team's builds as numbers, for `solveTeam`. Main stats count
 * as of the assumed level at least.
 */
export function createTeamProblem(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: readonly TeamConstraint[],
  assumedLevel = 0
) {
  const evaluator = createTeamEvaluator(
    database,
    teamId,
    objective,
    constraints,
    assumedLevel
  )
  const { members, domains, setRules } = evaluator
  const toAssignment = (team: Team): TeamAssignment =>
    Object.fromEntries(
      members.map(({ teamCharId }, i) => [teamCharId, [...team[i]]])
    )

  evaluator.checkTargets()
  const specs = [objective, ...constraints.map(({ target }) => target)]
  const compiled = compileTeamTargets(database, teamId, specs)
  const { stats } = compiled
  const targets = [...compiled.targets, ...stats.map(({ value }) => value)]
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
  const full: TeamProblem = {
    targets,
    minima: [...constraints, ...stats].map(({ minimum }) => minimum),
    inputs,
    members: members.map(({ teamCharId }) => {
      const rules = setRules[teamCharId]
      return {
        slots: allArtifactSlotKeys.map((slot) =>
          domains[teamCharId][slot].map((artifact) => ({
            id: artifact.id,
            set: artifact.setKey,
            values: artifactInputs(teamCharId, artifact, assumedLevel).flatMap(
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
  if (full.members.every(({ slots }) => slots.every((s) => s.length))) {
    const failed = specs.findIndex((_, i) => !hasValue(full, i))
    if (failed >= 0) throw new TeamTargetValueError(specs[failed])
  }
  // A minimum that every team reaches would only make the search slower.
  const open = openMinima(full)
  const problem: TeamProblem = {
    ...full,
    targets: [targets[0], ...open.map((i) => targets[i + 1])],
    minima: open.map((i) => full.minima[i]),
  }
  /** The values of a team, undefined for one that is not allowed. */
  function verify(team: Team): TeamValue | undefined {
    const assignment = toAssignment(team)
    if (evaluator.check(assignment).length) return undefined
    const { objective, constraints, stats } = evaluator.evaluate(assignment)
    const all = [...constraints, ...stats]
    return { objective, constraints: open.map((i) => all[i]) }
  }
  return { problem, evaluator, toAssignment, verify }
}
