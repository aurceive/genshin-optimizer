import { teamFixture } from './fixture.test-util'
import {
  allowedSets,
  assignmentAllowed,
  memberPool,
  teamInputSummary,
} from './inputSummary'

it('reports the pool of every member and the settings it leaves out', () => {
  const { database, teamId, members } = teamFixture()
  const config = (i: number) =>
    database.teamChars.get(members[i].teamCharId)!.optConfigId
  expect(teamInputSummary(database, teamId).members).toMatchObject(
    members.map(() => ({
      artifacts: 10,
      emptySlots: [],
      statMinimums: 0,
      belowAssumedLevel: 0,
    }))
  )

  database.arts.set(members[0].artifactIds[0], { level: 4 })
  database.optConfigs.set(config(0), {
    levelLow: 0,
    statFilters: { '["hp"]': [{ value: 1000, disabled: false }] },
    artExclusion: [members[1].artifactIds[1]],
  })
  database.optConfigs.set(config(1), {
    mainStatKeys: { sands: ['eleMas'], goblet: [], circlet: [] },
  })
  database.teams.set(teamId, {
    teamOptimize: { constraints: [], assumedLevel: 8 },
  })
  const { members: inputs, excludedArtifacts } = teamInputSummary(
    database,
    teamId
  )
  expect(inputs[0]).toMatchObject({
    artifacts: 9,
    statMinimums: 1,
    belowAssumedLevel: 1,
  })
  // the exclusion of one member applies to the other as well, and the default
  // level filter leaves out the +4 flower
  expect(inputs[1]).toMatchObject({ artifacts: 6, emptySlots: ['sands'] })
  expect(excludedArtifacts).toBe(1)
})

it('counts for the editors what passes one member’s filters', () => {
  const { database, teamId, members } = teamFixture()
  const [mitya, odette] = members
  database.optConfigs.set(
    database.teamChars.get(mitya.teamCharId)!.optConfigId,
    { artExclusion: [odette.artifactIds[0]] }
  )
  const pool = memberPool(database, teamId, mitya.teamCharId)
  expect(Object.keys(pool.filteredArtIdMap)).toHaveLength(9)
  expect(pool).toMatchObject({
    level: '9/10',
    equipped: '4/5',
    excluded: '0/1',
  })
})

it('lists the sets a member may use', () => {
  const all = allowedSets({}, 4)
  expect(all.allowed).toHaveLength(all.total)
  const none = allowedSets({ WanderersTroupe: [4] }, 4)
  expect(none.allowed).toHaveLength(none.total - 1)
  expect(allowedSets({ WanderersTroupe: [4] }, 2).allowed).toContain(
    'WanderersTroupe'
  )
})

it('tells whether a found team still passes the filters and set rules', () => {
  const { database, teamId, members } = teamFixture()
  const [mitya] = members
  const assignment = Object.fromEntries(
    members.map(({ teamCharId, artifactIds }) => [teamCharId, artifactIds])
  )
  const { optConfigId } = database.teamChars.get(mitya.teamCharId)!
  database.optConfigs.set(optConfigId, { levelLow: 0 })
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)

  const { setKey } = database.arts.get(mitya.artifactIds[0])!
  database.optConfigs.set(optConfigId, {
    artSetExclusion: { [setKey]: [2, 4] },
  })
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)

  database.optConfigs.set(optConfigId, {
    artSetExclusion: {},
    artExclusion: [mitya.artifactIds[0]],
  })
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)

  const minimum = (value: number, disabled = false) =>
    database.optConfigs.set(optConfigId, {
      artExclusion: [],
      statFilters: { '["basic","hp"]': [{ value, disabled }] },
    })
  minimum(1000)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)
  minimum(1e6)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)
  minimum(1e6, true)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)
})
