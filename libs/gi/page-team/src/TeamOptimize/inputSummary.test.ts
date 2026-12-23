import { teamFixture } from './fixture.test-util'
import { teamInputSummary } from './inputSummary'

it('reports the pool of every member and the settings it leaves out', () => {
  const { database, teamId, members } = teamFixture()
  const config = (i: number) =>
    database.teamChars.get(members[i].teamCharId)!.optConfigId
  expect(teamInputSummary(database, teamId).members).toMatchObject(
    members.map(() => ({
      artifacts: 10,
      emptySlots: [],
      ignoredStatMinimums: false,
      belowAssumedLevel: 0,
    }))
  )

  database.arts.set(members[0].artifactIds[0], { level: 4 })
  database.optConfigs.set(config(0), {
    levelLow: 0,
    mainStatAssumptionLevel: 20,
    statFilters: { '["hp"]': [{ value: 1000, disabled: false }] },
    artExclusion: [members[1].artifactIds[1]],
  })
  database.optConfigs.set(config(1), {
    mainStatKeys: { sands: ['eleMas'], goblet: [], circlet: [] },
  })
  const { members: inputs, excludedArtifacts } = teamInputSummary(
    database,
    teamId
  )
  expect(inputs[0]).toMatchObject({
    artifacts: 9,
    ignoredStatMinimums: true,
    belowAssumedLevel: 1,
  })
  // the exclusion of one member applies to the other as well, and the default
  // level filter leaves out the +4 flower
  expect(inputs[1]).toMatchObject({ artifacts: 6, emptySlots: ['sands'] })
  expect(excludedArtifacts).toBe(1)
})
