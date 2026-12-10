import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { runConstructiveTeamSearch } from './teamConstructiveSearch'
import * as teamDependencyGraph from './teamDependencyGraph'
import { constructTargetCandidates } from './teamTargetedConstruction'

function fixture() {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const chars = [
    ['Mitya', 'MagicGuide'],
    ['Odette', 'FavoniusSword'],
    ['Valeriy', 'FavoniusSword'],
    ['Sucrose', 'MagicGuide'],
  ] as const
  const ids = chars.map(([key, weapon]) => {
    db.chars.set(key, {
      key,
      level: 90,
      ascension: 6,
      constellation: 0,
      talent: { auto: 9, skill: 9, burst: 9 },
    })
    db.weapons.new({
      key: weapon,
      level: 90,
      ascension: 6,
      refinement: 1,
      location: key,
      lock: false,
    })
    for (const [index, slotKey] of allArtifactSlotKeys.entries())
      db.arts.new({
        setKey: 'WanderersTroupe',
        slotKey,
        rarity: 5,
        level: 20,
        mainStatKey: (['hp', 'atk', 'atk_', 'atk_', 'critRate_'] as const)[
          index
        ],
        substats: [],
        location: key,
        lock: false,
      })
    return db.teamChars.new(key, {
      customMultiTargets: [
        {
          name: 'burst',
          description: undefined,
          targets: [
            {
              weight: 1,
              path: ['burst', 'skillDmg'],
              hitMode: 'avgHit',
              bonusStats: {},
              description: '',
            },
          ],
        },
      ],
    })
  })
  const teamId = db.teams.new({
    loadoutData: ids.map((teamCharId) => ({
      teamCharId,
      buildType: 'equipped',
      buildId: '',
      buildTcId: '',
      compare: false,
      compareType: 'equipped',
      compareBuildId: '',
      compareBuildTcId: '',
    })),
  })
  const target = { teamCharId: ids[0], customTarget: 'burst' }
  const create = () => createTeamCandidateEvaluator(db, teamId, target, [])
  return { db, ids, teamId, target, create }
}

it('reports an empty constructive domain without requiring graph evaluation', async () => {
  const { db, ids, teamId, target } = fixture()
  db.optConfigs.set(db.teamChars.get(ids[0])!.optConfigId, {
    mainStatKeys: { sands: ['eleMas'], goblet: [], circlet: [] },
  })

  const events = []
  for await (const event of runConstructiveTeamSearch(db, teamId, target, [], {
    maxRegions: 1,
    progressEvery: 1,
  }))
    events.push(event)
  expect(events.at(-1)?.reason).toBe('exhausted')
  expect(events.at(-1)?.state.best).toBeUndefined()
  expect(events.at(-1)?.state.counts.incompatible).toBe(1)
})

it('reconstructs teams across rounds using only generated contexts', async () => {
  const { db, ids, teamId } = fixture()
  const target = { teamCharId: ids[2], customTarget: 'burst' }
  const verifier = createTeamCandidateEvaluator(db, teamId, target, [])
  const rounds: number[] = []
  let verified = 0
  const graph = vi.spyOn(teamDependencyGraph, 'extractTeamDependencyGraph')
  graph.mockReturnValue({
    nodes: [{ operation: 'const', operands: [], value: 1 }],
    roots: [0],
    dynamicKeys: [],
    unresolvedReads: [],
    nanComparisonReads: [],
  })
  try {
    const result = await constructTargetCandidates(db, teamId, target, [], {
      width: 8,
      perParent: 4,
      maxCandidatesPerSlot: 4,
      rounds: 2,
      rotateOrders: true,
      onRound: (round) => rounds.push(round),
      onVerified: (assignment, evaluation) => {
        expect(verifier.check(assignment)).toEqual([])
        expect(verifier.evaluate(assignment)).toEqual(evaluation)
        verified++
      },
    })
    expect(rounds).toEqual([1, 2])
    expect(verified).toBeGreaterThan(0)
    expect(result.proposed).toBe(verified)
    expect(result.best?.evaluation.feasible).toBe(true)
  } finally {
    graph.mockRestore()
  }
})

it('checks member shape, slots, existence, uniqueness and rejects invalid evaluation', () => {
  const { ids, create } = fixture()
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
  const { db, ids, teamId, create } = fixture()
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

it('enforces member filters, shared exclusions and set settings in check and domains', () => {
  const { db, ids, create } = fixture()
  const original = create().initial
  const config0 = db.teamChars.get(ids[0])!.optConfigId
  const config1 = db.teamChars.get(ids[1])!.optConfigId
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
    artExclusion: [original[ids[1]][0]],
    useExcludedArts: false,
    levelLow: 20,
    mainStatKeys: {
      sands: ['eleMas'],
      goblet: ['atk_'],
      circlet: ['critRate_'],
    },
    artSetExclusion: { WanderersTroupe: [4] },
  })
  db.optConfigs.set(config1, { excludedLocations: ['Mitya', 'Iansan'] })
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
  const { db, ids, teamId, target, create } = fixture()
  expect(() =>
    createTeamCandidateEvaluator(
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
    createTeamCandidateEvaluator(db, teamId, target, [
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
  const { db, ids, create } = fixture()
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
  const evaluator = create()
  expect(() => evaluator.evaluate(evaluator.initial)).toThrow(
    'Unresolved custom target path'
  )
})

it('rejects non-finite target values', () => {
  const { db, ids, create } = fixture()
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

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private baseline',
  () => {
    it('matches the calculator and compares unrounded constraint values', () => {
      const data = JSON.parse(
        readFileSync(process.env['GO_TEAM_BASELINE_EXPORT']!, 'utf8')
      )
      const db = new ArtCharDatabase(1, new SandboxStorage({}))
      const imported = db.importGOOD(data, false, false, true)
      expect(
        imported.characters.invalid.length +
          imported.weapons.invalid.length +
          imported.artifacts.invalid.length
      ).toBe(0)
      const team = db.teams.get('team_77')!
      const find = (key: string) =>
        team.loadoutData.find(
          (loadout) => db.teamChars.get(loadout?.teamCharId)?.key === key
        )!.teamCharId
      const objective = { teamCharId: find('Mitya'), customTarget: 'DMG*ERM' }
      const target = { teamCharId: find('Valeriy'), customTarget: 'Fav prob' }
      const create = (minimum: number) =>
        createTeamCandidateEvaluator(db, 'team_77', objective, [
          { target, minimum },
        ])
      const evaluator = create(0.9397)
      expect(evaluator.check(evaluator.initial)).toEqual([])
      const result = evaluator.evaluate(evaluator.initial)
      expect(result.objective).toBeCloseTo(8267474.407699972, 4)
      expect(result.constraints[0]).toBeCloseTo(0.939717601039, 10)
      expect(result.feasible).toBe(true)
      expect(
        create(result.constraints[0]).evaluate(evaluator.initial).feasible
      ).toBe(true)
      expect(
        create(result.constraints[0] + 1e-10).evaluate(evaluator.initial)
          .feasible
      ).toBe(false)

      const changed = structuredClone(evaluator.initial)
      const [a, b] = evaluator.members.map((m) => m.teamCharId)
      ;[changed[a][0], changed[b][0]] = [changed[b][0], changed[a][0]]
      expect(evaluator.check(changed)).toEqual([])
      const overrides = Object.fromEntries(
        evaluator.members.map(({ teamCharId }) => [
          teamCharId,
          { art: changed[teamCharId].map((id) => db.arts.get(id)!) },
        ])
      )
      const direct = (id: string, name: string) => {
        const member = db.teamChars.get(id)!
        const calc = getTeamDataCalc(
          db,
          'team_77',
          db.gender,
          id,
          0,
          overrides
        )![member.key]!.target
        const index = member.customMultiTargets.findIndex(
          (t) => t.name === name
        )
        return calc.get(calc.data[0].display!['custom'][index]).value
      }
      const changedResult = evaluator.evaluate(changed)
      expect(changedResult.objective).toBe(
        direct(objective.teamCharId, objective.customTarget)
      )
      expect(changedResult.constraints[0]).toBe(
        direct(target.teamCharId, target.customTarget)
      )
    })
  }
)
