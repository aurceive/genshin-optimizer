import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import { charKeyToLocCharKey } from '@genshin-optimizer/gi/consts'
import type {
  ICachedArtifact,
  OptConfig,
  TeamArtifactFilters,
} from '@genshin-optimizer/gi/db'

type Artifact = Pick<
  ICachedArtifact,
  'id' | 'slotKey' | 'level' | 'mainStatKey' | 'location'
>

/**
 * Which artifacts a member may use: the team's filters and the member's main
 * stats. The other filters of the member are of the single optimizer only.
 */
export function createTeamArtifactFilters(
  characters: readonly CharacterKey[],
  shared: TeamArtifactFilters
) {
  const { levelLow, levelHigh } = shared
  const teamLocations = new Set(characters.map(charKeyToLocCharKey))
  const excludedArtifacts = new Set(
    shared.useExcludedArts ? [] : shared.artExclusion
  )
  const excludedLocations = new Set(
    shared.excludedLocations.filter((location) => !teamLocations.has(location))
  )

  function violations(
    artifact: Artifact,
    config: Pick<OptConfig, 'mainStatKeys'>
  ) {
    const reasons: (
      | 'level'
      | 'mainStat'
      | 'excludedArtifact'
      | 'excludedLocation'
    )[] = []
    if (artifact.level < levelLow || artifact.level > levelHigh)
      reasons.push('level')
    if (
      artifact.slotKey === 'sands' ||
      artifact.slotKey === 'goblet' ||
      artifact.slotKey === 'circlet'
    ) {
      if (!config.mainStatKeys[artifact.slotKey].includes(artifact.mainStatKey))
        reasons.push('mainStat')
    }
    if (excludedArtifacts.has(artifact.id)) reasons.push('excludedArtifact')
    if (artifact.location && excludedLocations.has(artifact.location))
      reasons.push('excludedLocation')
    return reasons
  }

  return { violations }
}
