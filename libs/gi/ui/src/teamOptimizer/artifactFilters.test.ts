import { createTeamArtifactFilters } from './artifactFilters'

const shared = {
  levelLow: 16,
  levelHigh: 20,
  artExclusion: ['excluded'],
  useExcludedArts: false,
  excludedLocations: ['Sucrose' as const, 'Iansan' as const],
}
const config = {
  mainStatKeys: {
    sands: ['eleMas' as const],
    goblet: ['eleMas' as const],
    circlet: ['critRate_' as const],
  },
}
const flower = {
  id: 'other',
  slotKey: 'flower' as const,
  level: 20,
  mainStatKey: 'hp' as const,
  location: 'Sucrose' as const,
}

it('excludes for the whole team but allows what its members wear', () => {
  const filters = createTeamArtifactFilters(['Mitya', 'Sucrose'], shared)
  expect(filters.violations(flower, config)).toEqual([])
  const locked = { ...flower, lock: true }
  expect(filters.violations(locked, config)).toEqual([])
  expect(filters.violations({ ...flower, id: 'excluded' }, config)).toEqual([
    'excludedArtifact',
  ])
  expect(filters.violations({ ...flower, location: 'Iansan' }, config)).toEqual(
    ['excludedLocation']
  )
})

it('keeps the list of excluded artifacts while it is turned off', () => {
  const filters = createTeamArtifactFilters(['Sucrose'], {
    ...shared,
    useExcludedArts: true,
  })
  expect(filters.violations({ ...flower, id: 'excluded' }, config)).toEqual([])
})

it('applies the team’s levels and the member’s main stats', () => {
  const filters = createTeamArtifactFilters(['Mitya'], shared)
  const sands = {
    id: 'other',
    slotKey: 'sands' as const,
    level: 15,
    mainStatKey: 'atk_' as const,
    location: '' as const,
  }
  expect(filters.violations(sands, config)).toEqual(['level', 'mainStat'])
  expect(
    filters.violations({ ...sands, level: 16, mainStatKey: 'eleMas' }, config)
  ).toEqual([])
})
