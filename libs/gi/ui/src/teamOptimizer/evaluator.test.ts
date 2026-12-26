import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { createTeamEvaluator } from './evaluator'
import { teamFixture } from './fixture.test-util'

it('checks member shape, slots, existence, uniqueness and rejects invalid evaluation', () => {
  const { ids, create } = teamFixture()
  const evaluator = create()
  expect(evaluator.check(evaluator.initial)).toEqual([])
  const invalid = {
    ...evaluator.initial,
    [ids[0]]: [
      evaluator.initial[ids[1]][0],
      evaluator.initial[ids[0]][0],
      'missing',
      '',
      evaluator.initial[ids[0]][4],
    ],
    [ids[2]]: ['only one'],
    stranger: [],
  }
  delete invalid[ids[3]]
  const errors = evaluator.check(invalid).join('; ')
  expect(errors).toContain('Unexpected team member')
  expect(errors).toContain('Missing assignment')
  expect(errors).toContain('exactly five')
  expect(errors).toContain('duplicate item')
  expect(errors).toContain('has slot')
  expect(errors).toContain('does not exist')
  expect(errors).toContain('missing artifact ID')
  expect(() => evaluator.evaluate(invalid)).toThrow('Invalid assignment')
})

it('uses the selected saved build without changing the database', () => {
  const { db, ids, teamId, create } = teamFixture()
  const equipped = create().initial
  const extra = db.arts.new({
    setKey: 'WanderersTroupe',
    slotKey: 'flower',
    rarity: 5,
    level: 20,
    mainStatKey: 'hp',
    substats: [],
    location: '',
    lock: true,
  })
  const build = db.builds.new({
    characterKey: 'Mitya',
    weaponId: db.chars.get('Mitya')!.equippedWeapon,
    artifactIds: Object.fromEntries(
      allArtifactSlotKeys.map((slot, i) => [
        slot,
        i === 0 ? extra : equipped[ids[0]][i],
      ])
    ) as Record<(typeof allArtifactSlotKeys)[number], string>,
  })
  db.teams.setLoadoutDatum(teamId, ids[0], {
    buildType: 'real',
    buildId: build,
  })
  const snapshot = () =>
    Object.fromEntries(db.storage.keys.map((key) => [key, db.storage.get(key)]))
  const before = snapshot()
  const evaluator = create()
  expect(evaluator.initial[ids[0]][0]).toBe(extra)
  expect(evaluator.domains[ids[0]].flower.some((art) => art.id === extra)).toBe(
    true
  )
  expect(evaluator.check(evaluator.initial)).toEqual([])
  expect(Number.isFinite(evaluator.evaluate(evaluator.initial).objective)).toBe(
    true
  )
  expect(snapshot()).toEqual(before)
})

it('enforces the filters of the team, main stats and set settings in check and domains', () => {
  const { db, ids, teamId, create } = teamFixture()
  const original = create().initial
  const config0 = db.teamChars.get(ids[0])!.optConfigId
  db.chars.set('Iansan', {
    key: 'Iansan',
    level: 90,
    ascension: 6,
    constellation: 0,
    talent: { auto: 9, skill: 9, burst: 9 },
  })
  const outside = db.arts.new({
    setKey: 'WanderersTroupe',
    slotKey: 'flower',
    rarity: 5,
    level: 0,
    mainStatKey: 'hp',
    substats: [],
    location: 'Iansan',
    lock: true,
  })
  db.optConfigs.set(config0, {
    mainStatKeys: {
      sands: ['eleMas'],
      goblet: ['atk_'],
      circlet: ['critRate_'],
    },
    artSetExclusion: { WanderersTroupe: [4] },
  })
  db.teams.set(teamId, {
    teamOptimize: {
      constraints: [],
      artifactFilters: {
        levelLow: 20,
        levelHigh: 20,
        excludedLocations: ['Mitya', 'Iansan'],
        artExclusion: [original[ids[1]][0]],
        useExcludedArts: false,
      },
    },
  })
  const evaluator = create()
  const errors = evaluator.check(original).join('; ')
  expect(errors).toContain('mainStat')
  expect(errors).toContain('excludedArtifact')
  expect(errors).toContain('artifact set settings')
  expect(errors).not.toContain('excludedLocation')
  const altered = structuredClone(original)
  altered[ids[0]][0] = outside
  const outsideErrors = evaluator.check(altered).join('; ')
  expect(outsideErrors).toContain('level')
  expect(outsideErrors).toContain('excludedLocation')
  expect(
    evaluator.domains[ids[0]].flower.some((art) => art.id === outside)
  ).toBe(false)
  expect(
    evaluator.domains[ids[1]].flower.some(
      (art) => art.id === original[ids[1]][0]
    )
  ).toBe(false)
  expect(
    evaluator.domains[ids[0]].sands.some(
      (art) => art.id === original[ids[0]][2]
    )
  ).toBe(false)
})

it('rejects incomplete teams, missing weapons, unknown and ambiguous targets', () => {
  const { db, ids, teamId, target, create } = teamFixture()
  expect(() =>
    createTeamEvaluator(
      db,
      teamId,
      {
        ...target,
        teamCharId: 'unknown',
      },
      []
    )
  ).toThrow('Unknown target member')
  expect(() =>
    createTeamEvaluator(db, teamId, target, [
      {
        target,
        minimum: Number.NaN,
      },
    ])
  ).toThrow('constraint minimum')
  const member = db.teamChars.get(ids[0])!
  db.teamChars.set(ids[0], {
    customMultiTargets: [
      member.customMultiTargets[0],
      member.customMultiTargets[0],
    ],
  })
  expect(create).toThrow('exactly one custom target')
  db.teamChars.set(ids[0], { customMultiTargets: member.customMultiTargets })
  const weaponLookup = vi.spyOn(db.teams, 'getLoadoutWeaponId')
  weaponLookup.mockReturnValue('missing')
  expect(create).toThrow('Missing selected weapon')
  weaponLookup.mockReturnValue(db.chars.get('Mitya')!.equippedWeapon)
  expect(create).toThrow('Duplicate weapon')
  weaponLookup.mockRestore()
  const team = db.teams.get(teamId)!
  const lookup = vi.spyOn(db.teams, 'get')
  lookup.mockReturnValue({
    ...team,
    loadoutData: [
      team.loadoutData[0],
      team.loadoutData[0],
      ...team.loadoutData.slice(2),
    ],
  })
  expect(create).toThrow('Duplicate team member')
  lookup.mockReturnValue({
    ...team,
    loadoutData: [
      team.loadoutData[0],
      { ...team.loadoutData[1]!, teamCharId: db.teamChars.new('Mitya') },
      ...team.loadoutData.slice(2),
    ],
  })
  expect(create).toThrow('Duplicate character key')
  lookup.mockRestore()
  db.teams.set(teamId, { loadoutData: [] })
  expect(create).toThrow('Missing team member')
})

it('rejects custom target paths that the calculator would silently replace with zero', () => {
  const { db, ids, create } = teamFixture()
  const member = db.teamChars.get(ids[0])!
  const target = member.customMultiTargets[0]
  db.teamChars.set(ids[0], {
    customMultiTargets: [
      {
        ...target,
        targets: [{ ...target.targets[0], path: ['missing'] }],
      },
    ],
  })
  expect(() => create().checkTargets()).toThrow('Unresolved custom target path')
})

it('rejects non-finite target values', () => {
  const { db, ids, create } = teamFixture()
  const target = db.teamChars.get(ids[0])!.customMultiTargets[0]
  db.teamChars.set(ids[0], {
    customMultiTargets: [
      {
        ...target,
        expression: [
          { type: 'constant', value: 1 },
          { type: 'operation', operation: 'division' },
          { type: 'constant', value: 0 },
        ],
      },
    ],
  })
  const evaluator = create()
  expect(() => evaluator.evaluate(evaluator.initial)).toThrow('Non-finite')
})
