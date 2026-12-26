import { teamFixture } from './fixture.test-util'
import {
  renameTeamTarget,
  searchConfig,
  settingsFromConfig,
  targetGroups,
  targetSpec,
} from './targets'

const mitya = { character: 'Mitya', target: 'burst' } as const
const odette = { character: 'Odette', target: 'burst' } as const

function fixture() {
  const data = teamFixture()
  data.database.teams.set(data.teamId, {
    teamTargets: [{ name: 'sum', expression: '[Mitya: burst] * 2' }],
  })
  return data
}

it('offers team targets and then the targets of every member', () => {
  const { database, teamId } = fixture()
  expect(targetGroups(database, teamId)).toEqual([
    { targets: [{ teamTarget: 'sum' }] },
    { character: 'Mitya', targets: [mitya] },
    { character: 'Odette', targets: [odette] },
  ])
})

it('keeps the selection in the team, by name', () => {
  const { database, teamId } = fixture()
  const teamOptimize = {
    objective: mitya,
    constraints: [{ target: { teamTarget: 'sum' }, minimum: 5 }, {}],
  }
  database.teams.set(teamId, { teamOptimize })
  expect(database.teams.get(teamId)!.teamOptimize).toEqual(teamOptimize)
  database.teams.set(teamId, {
    teamOptimize: {
      objective: { character: 'Nobody', target: 'burst' },
      constraints: [{ target: {}, minimum: Number.NaN }],
    } as never,
  })
  expect(database.teams.get(teamId)!.teamOptimize).toEqual({
    constraints: [{}],
  })
})

it('gives the search its inputs only when the settings are complete', () => {
  const { database, teamId, members } = fixture()
  expect(searchConfig(database, teamId, { constraints: [] })).toBeUndefined()
  expect(
    searchConfig(database, teamId, {
      objective: mitya,
      constraints: [{ minimum: 1 }],
    })
  ).toBeUndefined()
  expect(
    searchConfig(database, teamId, {
      objective: mitya,
      constraints: [{ target: { teamTarget: 'sum' }, minimum: 5 }],
    })
  ).toEqual({
    objective: { teamCharId: members[0].teamCharId, customTarget: 'burst' },
    constraints: [{ target: { expression: '[Mitya: burst] * 2' }, minimum: 5 }],
  })
  expect(targetSpec(database, teamId, { teamTarget: 'gone' })).toBeUndefined()
  database.teams.set(teamId, { teamTargets: [{ name: 'new', expression: '' }] })
  expect(targetSpec(database, teamId, { teamTarget: 'new' })).toEqual({
    expression: '',
  })
})

it('fills the form from a saved search while its targets exist', () => {
  const { database, teamId } = fixture()
  const settings = {
    objective: { teamTarget: 'sum' },
    constraints: [{ target: odette, minimum: 1 }],
    assumedLevel: 20,
    plot: mitya,
  }
  const config = searchConfig(database, teamId, settings)!
  expect(config.assumedLevel).toBe(20)
  expect(config.plot).toEqual(targetSpec(database, teamId, mitya))
  // a search without the chosen chart would not be what was asked for
  const gone = { ...settings, plot: { teamTarget: 'gone' } }
  expect(searchConfig(database, teamId, gone)).toBeUndefined()
  expect(settingsFromConfig(database, teamId, config)).toEqual(settings)
  database.teams.set(teamId, {
    teamTargets: [{ name: 'sum', expression: '[Mitya: burst] * 3' }],
  })
  expect(settingsFromConfig(database, teamId, config)).toBeUndefined()
})

it('follows a renamed team target', () => {
  expect(
    renameTeamTarget(
      {
        objective: { teamTarget: 'sum' },
        constraints: [{ target: { teamTarget: 'sum' }, minimum: 1 }, {}],
        assumedLevel: 20,
        plot: { teamTarget: 'sum' },
      },
      'sum',
      'total'
    )
  ).toEqual({
    objective: { teamTarget: 'total' },
    constraints: [{ target: { teamTarget: 'total' }, minimum: 1 }, {}],
    assumedLevel: 20,
    plot: { teamTarget: 'total' },
  })
})
