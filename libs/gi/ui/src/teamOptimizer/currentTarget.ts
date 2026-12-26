import type { ArtCharDatabase, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { artifactOverride, currentAssignment } from './assumedLevel'
import { evaluateTeamExpression } from './expression'
import { evaluateRotation } from './rotation'
import {
  resolveTeamRef,
  resolveTeamTargetSpec,
  type TeamTarget,
  teamTargetKey,
} from './target'

/** Member targets that can be used in team expressions, per member. */
export function teamMemberTargets(database: ArtCharDatabase, teamId: string) {
  return (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) => {
    const member = loadout && database.teamChars.get(loadout.teamCharId)
    if (!loadout || !member) return []
    return [
      {
        teamCharId: loadout.teamCharId,
        characterKey: member.key as string,
        targets: member.customMultiTargets.map(({ name }) => name),
      },
    ]
  })
}

/**
 * Value of a team target with the members' current builds, or with the given
 * artifacts instead, computed by the standard team calculator (without the
 * optimizer's filters and set rules). Main stats count as of the assumed level
 * at least.
 */
export function evaluateCurrentTeamTarget(
  database: ArtCharDatabase,
  teamId: string,
  spec: TeamTargetSpec,
  assignment: Readonly<Record<string, readonly string[]>> = currentAssignment(
    database,
    teamId
  ),
  assumedLevel = 0
): number {
  const override = artifactOverride(database, assignment, assumedLevel)
  const members = teamMemberTargets(database, teamId)
  const { leaves, expression } = resolveTeamTargetSpec(spec, members)
  const values = new Map<string, number>()
  for (const leaf of leaves) {
    if ('rotation' in leaf) {
      values.set(
        teamTargetKey(leaf),
        evaluateRotation(
          database,
          teamId,
          leaf.rotation,
          assignment,
          assumedLevel
        )
      )
      continue
    }
    const { teamCharId, customTarget } = leaf
    const member = database.teamChars.get(teamCharId)!
    const index = member.customMultiTargets.findIndex(
      ({ name }) => name === customTarget
    )
    if (index < 0)
      throw new Error(`${member.key} has no custom target "${customTarget}"`)
    const calc = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      teamCharId,
      0,
      override
    )?.[member.key]?.target
    const node = calc?.data[0]?.display?.['custom']?.[index]
    if (!calc || !node) throw new Error(`Cannot compute ${customTarget}`)
    values.set(teamTargetKey(leaf), calc.get(node).value)
  }
  const leafValue = (leaf: TeamTarget) => values.get(teamTargetKey(leaf))!
  if (!expression) return leafValue(leaves[0])
  return evaluateTeamExpression(expression, (character, customTarget) =>
    leafValue(resolveTeamRef(character, customTarget, members))
  )
}
