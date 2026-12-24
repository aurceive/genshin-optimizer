import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import { charKeyToLocCharKey } from '@genshin-optimizer/gi/consts'
import type { ICachedArtifact, OptConfig } from '@genshin-optimizer/gi/db'

type ArtifactFilterConfig = Pick<
  OptConfig,
  | 'levelLow'
  | 'levelHigh'
  | 'mainStatKeys'
  | 'artExclusion'
  | 'useExcludedArts'
  | 'excludedLocations'
>
type Artifact = Pick<
  ICachedArtifact,
  'id' | 'slotKey' | 'level' | 'mainStatKey' | 'location'
>
type TeamMember = { characterKey: CharacterKey; config: ArtifactFilterConfig }

export function createTeamArtifactFilters(members: TeamMember[]) {
  const teamLocations = new Set(
    members.map(({ characterKey }) => charKeyToLocCharKey(characterKey))
  )
  const excludedArtifacts = new Set(
    members.flatMap(({ config }) =>
      config.useExcludedArts ? [] : config.artExclusion
    )
  )
  const excludedLocations = new Set(
    members.flatMap(({ config }) =>
      config.excludedLocations.filter(
        (location) => !teamLocations.has(location)
      )
    )
  )

  function violations(artifact: Artifact, config: ArtifactFilterConfig) {
    const reasons: (
      | 'level'
      | 'mainStat'
      | 'excludedArtifact'
      | 'excludedLocation'
    )[] = []
    if (artifact.level < config.levelLow || artifact.level > config.levelHigh)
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

  return { excludedArtifacts, excludedLocations, violations }
}
