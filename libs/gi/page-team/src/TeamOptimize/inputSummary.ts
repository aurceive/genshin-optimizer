import type {
  ArtifactSlotKey,
  CharacterKey,
  LocationCharacterKey,
} from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase, OptConfig } from '@genshin-optimizer/gi/db'
import { createTeamArtifactFilters } from '@genshin-optimizer/gi/ui'

export type MemberInput = {
  teamCharId: string
  characterKey: CharacterKey
  /** Artifacts that pass the filters. */
  artifacts: number
  /** Slots without any artifact: no team can be built. */
  emptySlots: ArtifactSlotKey[]
  /** Minimum final stats are set, which the team search does not use. */
  ignoredStatMinimums: boolean
  /**
   * Artifacts below the assumed main stat level of the character, which the team
   * search counts at their current level.
   */
  belowAssumedLevel: number
}

/**
 * What the team search takes from the inventory and the members' settings, and
 * the settings it leaves out.
 */
export function teamInputSummary(database: ArtCharDatabase, teamId: string) {
  const members = (database.teams.get(teamId)?.loadoutData ?? []).flatMap(
    (loadout) => {
      const teamChar = loadout && database.teamChars.get(loadout.teamCharId)
      const config: OptConfig | undefined =
        teamChar && database.optConfigs.get(teamChar.optConfigId)
      return loadout && teamChar && config
        ? [
            {
              teamCharId: loadout.teamCharId,
              characterKey: teamChar.key,
              config,
            },
          ]
        : []
    }
  )
  const filters = createTeamArtifactFilters(members)
  const artifacts = database.arts.values
  return {
    members: members.map(
      ({ teamCharId, characterKey, config }): MemberInput => {
        const pool = artifacts.filter(
          (art) => !filters.violations(art, config).length
        )
        const slots = new Set(pool.map(({ slotKey }) => slotKey))
        return {
          teamCharId,
          characterKey,
          artifacts: pool.length,
          emptySlots: allArtifactSlotKeys.filter((slot) => !slots.has(slot)),
          ignoredStatMinimums: Object.values(config.statFilters).some((rows) =>
            rows.some(({ disabled }) => !disabled)
          ),
          belowAssumedLevel: pool.filter(
            ({ level, rarity }) =>
              level < Math.min(config.mainStatAssumptionLevel, rarity * 4)
          ).length,
        }
      }
    ),
    /** Exclusions of any member apply to the whole team. */
    excludedArtifacts: filters.excludedArtifacts.size,
    excludedLocations: [...filters.excludedLocations] as LocationCharacterKey[],
  }
}
