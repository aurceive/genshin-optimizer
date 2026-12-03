import { createTeamArtifactFilters } from './teamArtifactFilters'

const config = {
  levelLow: 16,
  levelHigh: 20,
  mainStatKeys: {
    sands: ['eleMas' as const],
    goblet: ['eleMas' as const],
    circlet: ['critRate_' as const],
  },
  artExclusion: ['excluded'],
  useExcludedArts: false,
  excludedLocations: ['Sucrose' as const, 'Iansan' as const],
}
const flower = {
  id: 'excluded',
  slotKey: 'flower' as const,
  level: 20,
  mainStatKey: 'hp' as const,
  location: 'Sucrose' as const,
}

it('combines active exclusions globally but allows other team members', () => {
  const filters = createTeamArtifactFilters([
    { characterKey: 'Mitya', config },
    {
      characterKey: 'Sucrose',
      config: { ...config, artExclusion: ['inactive'], useExcludedArts: true },
    },
  ])
  expect(filters.violations(flower, config)).toEqual(['excludedArtifact'])
  expect(
    filters.violations(flower, {
      ...config,
      artExclusion: [],
      useExcludedArts: true,
    })
  ).toEqual(['excludedArtifact'])
  expect(filters.violations({ ...flower, id: 'inactive' }, config)).toEqual([])
  const locked = { ...flower, id: 'locked', lock: true }
  expect(filters.violations(locked, config)).toEqual([])
  expect(
    filters.violations({ ...flower, id: 'other', location: 'Iansan' }, config)
  ).toEqual(['excludedLocation'])
})

it('applies each member’s level and main-stat restrictions', () => {
  const filters = createTeamArtifactFilters([{ characterKey: 'Mitya', config }])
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
