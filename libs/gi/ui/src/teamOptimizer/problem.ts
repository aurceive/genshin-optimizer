import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  TeamConstraint,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import type {
  Team,
  TeamCurveValue,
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
 * as of the assumed level at least. With `plot`, `curve` has what
 * `solveTeamCurve` needs to show the objective against that target.
 */
export function createTeamProblem(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: readonly TeamConstraint[],
  assumedLevel = 0,
  plot?: TeamTargetSpec
) {
  const evaluator = createTeamEvaluator(
    database,
    teamId,
    objective,
    // evaluated like a constraint, but nothing has to be reached
    plot ? [...constraints, { target: plot, minimum: 0 }] : constraints,
    assumedLevel
  )
  const { members, domains, setRules } = evaluator
  const toAssignment = (team: Team): TeamAssignment =>
    Object.fromEntries(
      members.map(({ teamCharId }, i) => [teamCharId, [...team[i]]])
    )

  evaluator.checkTargets()
  const specs = [objective, ...constraints.map(({ target }) => target)]
  const plotted = plot ? [plot] : []
  const compiled = compileTeamTargets(database, teamId, [...specs, ...plotted])
  const { stats } = compiled
  const targets = [
    ...compiled.targets.slice(0, specs.length),
    ...stats.map(({ value }) => value),
  ]
  const plotTargets = compiled.targets.slice(specs.length)
  const keys = new Set<string>()
  forEachNodes(
    [...targets, ...plotTargets],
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
    if (plot && !hasValue({ ...full, targets: plotTargets }, 0))
      throw new TeamTargetValueError(plot)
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
    const value = valuesOfTeam(team)
    if (!value) return undefined
    const { objective, constraints } = value
    return { objective, constraints }
  }
  function valuesOfTeam(team: Team) {
    const assignment = toAssignment(team)
    if (evaluator.check(assignment).length) return undefined
    const { objective, constraints, stats } = evaluator.evaluate(assignment)
    const all = [...constraints.slice(0, specs.length - 1), ...stats]
    return {
      objective,
      constraints: open.map((i) => all[i]),
      plotted: constraints[specs.length - 1],
    }
  }
  const curve = plot && {
    stat: plotTargets[0],
    verify(team: Team): TeamCurveValue | undefined {
      const value = valuesOfTeam(team)
      if (!value) return undefined
      const { plotted, ...rest } = value
      return { ...rest, stat: plotted }
    },
  }
  return { problem, evaluator, toAssignment, verify, curve }
}
