import {
  artifactsBySlot,
  equipChanges,
  equipTeam,
  hasAllArtifacts,
  saveTeamBuilds,
} from './applyResult'
import { teamFixture } from './fixture.test-util'

/** The members swap their artifacts. */
function swapped() {
  const data = teamFixture()
  const [mitya, odette] = data.members
  const assignment = {
    [mitya.teamCharId]: odette.artifactIds,
    [odette.teamCharId]: mitya.artifactIds,
  }
  return { ...data, assignment }
}

it('saves one build per member and can switch the loadouts to them', () => {
  const { database, teamId, members, assignment } = swapped()
  const ids = saveTeamBuilds(database, teamId, assignment, 'best', true)
  expect(ids).toHaveLength(2)
  expect(database.builds.get(ids[0])).toMatchObject({
    name: 'best',
    artifactIds: artifactsBySlot(members[1].artifactIds),
    weaponId: members[0].weaponId,
  })
  expect(
    database.teams.get(teamId)!.loadoutData.map((l) => l?.buildId)
  ).toEqual([ids[0], ids[1], undefined, undefined])
  // nothing is moved
  expect(database.arts.get(members[0].artifactIds[0])!.location).toBe('Mitya')
})

it('counts what equipping would move, and from whom', () => {
  const { database, teamId, members, assignment } = swapped()
  // the members only trade with each other
  expect(equipChanges(database, teamId, assignment)).toEqual({
    changed: 10,
    from: [],
  })
  database.arts.set(members[1].artifactIds[0], { location: 'Sucrose' })
  expect(equipChanges(database, teamId, assignment).from).toEqual(['Sucrose'])
})

it('equips the whole team', () => {
  const { database, teamId, members, assignment } = swapped()
  equipTeam(database, teamId, assignment, true)
  expect(database.chars.get('Mitya')!.equippedArtifacts).toEqual(
    artifactsBySlot(members[1].artifactIds)
  )
  expect(database.chars.get('Odette')!.equippedArtifacts).toEqual(
    artifactsBySlot(members[0].artifactIds)
  )
  expect(database.chars.get('Mitya')!.equippedWeapon).toBe(members[0].weaponId)
  expect(equipChanges(database, teamId, assignment).changed).toBe(0)
})

it('knows when an artifact of the result is gone', () => {
  const { database, members, assignment } = swapped()
  expect(hasAllArtifacts(database, assignment)).toBe(true)
  database.arts.remove(members[0].artifactIds[0])
  expect(hasAllArtifacts(database, assignment)).toBe(false)
})
