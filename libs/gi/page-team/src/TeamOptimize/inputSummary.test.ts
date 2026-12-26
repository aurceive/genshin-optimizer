import type { TeamArtifactFilters } from '@genshin-optimizer/gi/db'
import { teamFixture } from './fixture.test-util'
import {
  allowedSets,
  assignmentAllowed,
  memberPool,
  teamFilterTotals,
  teamInputSummary,
} from './inputSummary'

type Fixture = ReturnType<typeof teamFixture>
const setFilters = (
  { database, teamId }: Pick<Fixture, 'database' | 'teamId'>,
  change: Partial<TeamArtifactFilters>
) =>
  database.teams.set(teamId, ({ teamOptimize }) => ({
    teamOptimize: {
      constraints: [],
      ...teamOptimize,
      artifactFilters: {
        ...database.teams.getArtifactFilters(teamId),
        ...change,
      },
    },
  }))

it('reports the pool of every member', () => {
  const { database, teamId, members } = teamFixture()
  const config = (i: number) =>
    database.teamChars.get(members[i].teamCharId)!.optConfigId
  expect(teamInputSummary(database, teamId)).toMatchObject(
    members.map(() => ({
      artifacts: 10,
      emptySlots: [],
      statMinimums: 0,
      belowAssumedLevel: 0,
    }))
  )

  database.arts.set(members[0].artifactIds[0], { level: 4 })
  database.optConfigs.set(config(0), {
    statFilters: { '["hp"]': [{ value: 1000, disabled: false }] },
  })
  database.optConfigs.set(config(1), {
    mainStatKeys: { sands: ['eleMas'], goblet: [], circlet: [] },
  })
  database.teams.set(teamId, {
    teamOptimize: { constraints: [], assumedLevel: 8 },
  })
  // the default level filter leaves out the +4 flower
  expect(teamInputSummary(database, teamId)[0].artifacts).toBe(9)
  setFilters(
    { database, teamId },
    { levelLow: 0, artExclusion: [members[1].artifactIds[1]] }
  )
  const inputs = teamInputSummary(database, teamId)
  expect(inputs[0]).toMatchObject({
    artifacts: 9,
    statMinimums: 1,
    belowAssumedLevel: 1,
  })
  expect(inputs[1]).toMatchObject({ artifacts: 7, emptySlots: ['sands'] })
})

it('counts for the editors what passes the team’s filters', () => {
  const { database, teamId, members } = teamFixture()
  const [mitya, odette] = members
  database.chars.set('Sucrose', { key: 'Sucrose', level: 1 })
  database.arts.new({
    ...database.arts.get(mitya.artifactIds[0])!,
    location: 'Sucrose',
  })
  setFilters({ database, teamId }, { artExclusion: [odette.artifactIds[0]] })
  const poolSize = () =>
    Object.keys(memberPool(database, teamId, mitya.teamCharId)).length
  expect(poolSize()).toBe(10)
  expect(teamFilterTotals(database, teamId)).toEqual({
    level: '10/11',
    equipped: '1',
    excluded: '0/1',
  })
  // the members' own locations stay allowed
  setFilters({ database, teamId }, { excludedLocations: ['Sucrose', 'Mitya'] })
  expect(poolSize()).toBe(9)
  expect(teamFilterTotals(database, teamId).equipped).toBe('0/1')
})

it('has nothing to do with the members’ filters of the same kind', () => {
  const { database, teamId, members } = teamFixture()
  const [mitya, odette] = members
  const { optConfigId } = database.teamChars.get(mitya.teamCharId)!
  database.chars.set('Sucrose', { key: 'Sucrose', level: 1 })
  database.arts.set(odette.artifactIds[0], { location: 'Sucrose' })
  const before = teamInputSummary(database, teamId)
  database.optConfigs.set(optConfigId, {
    levelLow: 0,
    levelHigh: 4,
    excludedLocations: ['Sucrose'],
    artExclusion: mitya.artifactIds,
  })
  const own = database.optConfigs.get(optConfigId)
  expect(own).toMatchObject({
    levelHigh: 4,
    excludedLocations: ['Sucrose'],
    artExclusion: mitya.artifactIds,
  })
  expect(teamInputSummary(database, teamId)).toEqual(before)

  setFilters({ database, teamId }, { levelLow: 12, artExclusion: [] })
  expect(database.optConfigs.get(optConfigId)).toEqual(own)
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
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)

  const { setKey } = database.arts.get(mitya.artifactIds[0])!
  database.optConfigs.set(optConfigId, {
    artSetExclusion: { [setKey]: [2, 4] },
  })
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)

  database.optConfigs.set(optConfigId, {
    artSetExclusion: {},
  })
  setFilters({ database, teamId }, { artExclusion: [mitya.artifactIds[0]] })
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)
  setFilters({ database, teamId }, { artExclusion: [] })

  const minimum = (value: number, disabled = false) =>
    database.optConfigs.set(optConfigId, {
      statFilters: { '["basic","hp"]': [{ value, disabled }] },
    })
  minimum(1000)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)
  minimum(1e6)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(false)
  minimum(1e6, true)
  expect(assignmentAllowed(database, teamId, assignment)).toBe(true)
})
