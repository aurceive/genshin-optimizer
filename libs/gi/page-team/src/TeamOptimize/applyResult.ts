import type {
  ArtifactSlotKey,
  LocationCharacterKey,
} from '@genshin-optimizer/gi/consts'
import {
  allArtifactSlotKeys,
  charKeyToLocCharKey,
} from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'

/** Artifact IDs of each member (by teamCharId), in slot order. */
export type TeamAssignment = Record<string, string[]>

export const artifactsBySlot = (ids: readonly string[]) =>
  Object.fromEntries(
    allArtifactSlotKeys.map((slot, i) => [slot, ids[i]])
  ) as Record<ArtifactSlotKey, string>

function resultMembers(
  database: ArtCharDatabase,
  teamId: string,
  assignment: TeamAssignment
) {
  return (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) => {
    const teamChar = loadout && database.teamChars.get(loadout.teamCharId)
    const artifactIds = loadout && assignment[loadout.teamCharId]
    return loadout && teamChar && artifactIds
      ? [{ loadout, characterKey: teamChar.key, artifactIds }]
      : []
  })
}

/** Whether every artifact of the result is still in the database. */
export const hasAllArtifacts = (
  database: ArtCharDatabase,
  assignment: TeamAssignment
) =>
  Object.values(assignment)
    .flat()
    .every((id) => !!database.arts.get(id))

/**
 * Saves the result as one build per member, with the weapon of the loadout. With
 * `select`, the team's loadouts switch to the new builds.
 */
export function saveTeamBuilds(
  database: ArtCharDatabase,
  teamId: string,
  assignment: TeamAssignment,
  name: string,
  select: boolean
): string[] {
  return resultMembers(database, teamId, assignment).map(
    ({ loadout, characterKey, artifactIds }) => {
      const buildId = database.builds.new({
        characterKey,
        name,
        artifactIds: artifactsBySlot(artifactIds),
        weaponId: database.teams.getLoadoutWeaponId(loadout),
        srcTeamCharId: loadout.teamCharId,
      })
      if (select && buildId)
        database.teams.setLoadoutDatum(teamId, loadout.teamCharId, {
          buildType: 'real',
          buildId,
        })
      return buildId
    }
  )
}

/** What equipping the result would move. */
export function equipChanges(
  database: ArtCharDatabase,
  teamId: string,
  assignment: TeamAssignment
) {
  const members = resultMembers(database, teamId, assignment)
  const own = new Set(
    members.map(({ characterKey }) => charKeyToLocCharKey(characterKey))
  )
  let changed = 0
  const from = new Set<LocationCharacterKey>()
  for (const { characterKey, artifactIds } of members) {
    const location = charKeyToLocCharKey(characterKey)
    for (const id of artifactIds) {
      const art = database.arts.get(id)
      if (!art || art.location === location) continue
      changed++
      if (art.location && !own.has(art.location)) from.add(art.location)
    }
  }
  return { changed, from: [...from] }
}

/**
 * Equips the result and the loadouts' weapons on the members. With `select`,
 * the team's loadouts switch to the equipped builds.
 */
export function equipTeam(
  database: ArtCharDatabase,
  teamId: string,
  assignment: TeamAssignment,
  select: boolean
) {
  const members = resultMembers(database, teamId, assignment)
  // Read the weapons first: a loadout that uses the equipped weapon would see
  // the change.
  const weapons = members.map(({ loadout }) =>
    database.teams.getLoadoutWeaponId(loadout)
  )
  members.forEach(({ loadout, characterKey, artifactIds }, i) => {
    const location = charKeyToLocCharKey(characterKey)
    for (const id of artifactIds) database.arts.set(id, { location })
    const weaponId = weapons[i]
    if (weaponId) database.weapons.set(weaponId, { location })
    if (select)
      database.teams.setLoadoutDatum(teamId, loadout.teamCharId, {
        buildType: 'equipped',
      })
  })
}
