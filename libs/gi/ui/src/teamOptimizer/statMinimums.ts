import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { reachesMinima } from '@genshin-optimizer/gi/team-solver'
import type { NumNode } from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { statFilterToNumNode } from '../util/statFilterToNumNode'

type TeamData = NonNullable<ReturnType<typeof getTeamDataCalc>>

/**
 * The least final stats that the members' own settings ask for, by the member
 * and in the order of the settings, as the single optimizer reads them.
 */
export function memberStatMinimums(
  database: ArtCharDatabase,
  teamCharId: string,
  teamData: TeamData
): { value: NumNode; minimum: number }[] {
  const member = database.teamChars.get(teamCharId)
  const config = member && database.optConfigs.get(member.optConfigId)
  const data = member && teamData[member.key]?.target.data[0]
  return config && data ? statFilterToNumNode(data, config.statFilters) : []
}

/** Whether these builds reach the minimum stats of every member. */
export function reachesStatMinimums(
  database: ArtCharDatabase,
  teamId: string,
  assignment: Readonly<Record<string, readonly string[]>>
): boolean {
  const override = Object.fromEntries(
    Object.entries(assignment).map(([teamCharId, ids]) => [
      teamCharId,
      { art: ids.flatMap((id) => database.arts.get(id) ?? []) },
    ])
  )
  return Object.keys(assignment).every((teamCharId) => {
    const member = database.teamChars.get(teamCharId)
    const config = member && database.optConfigs.get(member.optConfigId)
    if (!config || !hasStatMinimums(config)) return true
    const teamData = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      teamCharId,
      0,
      override
    )
    const calc = teamData?.[member.key]?.target
    return (
      !!calc &&
      memberStatMinimums(database, teamCharId, teamData!).every(
        ({ value, minimum }) =>
          reachesMinima([calc.get(value).value], [minimum])
      )
    )
  })
}

/** Whether a member asks for any minimum stats. */
export const hasStatMinimums = ({
  statFilters,
}: {
  statFilters: Record<string, { disabled: boolean }[]>
}) =>
  Object.values(statFilters).some((rows) =>
    rows.some(({ disabled }) => !disabled)
  )
