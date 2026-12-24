import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { resolveTeamTargetSpec, type TeamTargetSpec } from './teamCandidate'
import { evaluateTeamExpression } from './teamExpression'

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
 * optimizer's filters and set rules).
 */
export function evaluateCurrentTeamTarget(
  database: ArtCharDatabase,
  teamId: string,
  spec: TeamTargetSpec,
  assignment?: Readonly<Record<string, readonly string[]>>
): number {
  const override =
    assignment &&
    Object.fromEntries(
      Object.entries(assignment).map(([teamCharId, ids]) => [
        teamCharId,
        { art: ids.flatMap((id) => database.arts.get(id) ?? []) },
      ])
    )
  const members = teamMemberTargets(database, teamId)
  const { leaves, expression } = resolveTeamTargetSpec(spec, members)
  const values = new Map<string, number>()
  for (const { teamCharId, customTarget } of leaves) {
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
    values.set(JSON.stringify([teamCharId, customTarget]), calc.get(node).value)
  }
  const leafValue = (teamCharId: string, customTarget: string) =>
    values.get(JSON.stringify([teamCharId, customTarget]))!
  if (!expression)
    return leafValue(leaves[0].teamCharId, leaves[0].customTarget)
  return evaluateTeamExpression(expression, (character, customTarget) =>
    leafValue(
      members.find(({ characterKey }) => characterKey === character)!
        .teamCharId,
      customTarget
    )
  )
}
