import type { ArtCharDatabase, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { evaluateCurrentTeamTarget } from './currentTarget'
import { createTeamEvaluator } from './evaluator'
import { hostedWorker, teamFixture } from './fixture.test-util'
import { createTeamProblem } from './problem'
import { exportSearchDatabase, searchTeam } from './searchTeam'
import { importStellarRotation } from './stellarRotation'

const attack = (path: string[], hits: number, more: object = {}) => ({
  path,
  hits,
  hitMode: 'avgHit',
  element: 'anemo',
  limits: [],
  states: [],
  onField: 'Mitya',
  description: 'as shown there',
  ...more,
})
const buff = (owner: string, path: string[], value?: string) => ({
  owner,
  path,
  ...(value !== undefined && { value }),
})
// Valeriy's buff to the DMG of an Electro character on the field
const momentum = ['Valeriy', 'a4Momentum']
const offensive = { Valeriy: { chargedOffensive: 'on' } }
const withMomentum = {
  Valeriy: { ...offensive.Valeriy, a4Momentum: '50' },
}
const burst = ['burst', 'skillDmg']
const text = (attacks: object, more: object = {}) =>
  JSON.stringify({
    type: 'StellarOptimizer.TeamRotation',
    version: 1,
    attacks,
    rotationTime: 20,
    ...more,
  })
const total: TeamTargetSpec = { expression: '[Team: main]' }

function imported(
  { db, teamId }: { db: ArtCharDatabase; teamId: string },
  json: string
) {
  const result = importStellarRotation(db, teamId, json, ' main ')!
  db.teams.set(teamId, { teamRotations: [result.rotation] })
  return result
}
/** What the calculator gives for one hit with the team's own settings. */
function single(
  { db, teamId, ids }: ReturnType<typeof teamFixture>,
  member: number,
  path: string[]
) {
  const old = db.teamChars.get(ids[member])!.customMultiTargets
  db.teamChars.set(ids[member], {
    customMultiTargets: [
      {
        name: 'one',
        description: undefined,
        targets: [
          {
            weight: 1,
            path,
            hitMode: 'avgHit',
            bonusStats: {},
            description: '',
          },
        ],
      },
    ],
  })
  const value = evaluateCurrentTeamTarget(db, teamId, {
    teamCharId: ids[member],
    customTarget: 'one',
  })
  db.teamChars.set(ids[member], { customMultiTargets: old })
  return value
}

describe('a rotation', () => {
  it('has the damage of its hits with the buffs of each', () => {
    const fixture = teamFixture()
    const { db, teamId, ids } = fixture
    db.teamChars.set(ids[2], { conditional: offensive })
    const plain = single(fixture, 0, burst)
    db.teamChars.set(ids[2], { conditional: withMomentum })
    const buffed = single(fixture, 0, burst)
    expect(buffed).toBeGreaterThan(plain)

    const states = [buff('Valeriy', momentum, '50')]
    const damage = (json: string) => {
      const { report } = imported(fixture, json)
      expect(report.unknownBuffs).toEqual([])
      return evaluateCurrentTeamTarget(db, teamId, total)
    }
    const bursts = (hits: number, more: object) => ({
      Mitya: [attack(burst, hits, more)],
    })
    // the loadout has the buff on; an attack that says nothing keeps it
    expect(damage(text(bursts(2, {})))).toBeCloseTo(2 * buffed, 6)
    // ... unless the rotation has the say
    const rotationBuffs = [buff('Valeriy', momentum)]
    expect(damage(text(bursts(2, {}), { rotationBuffs }))).toBeCloseTo(
      2 * plain,
      6
    )
    const off = { limits: [{ ...rotationBuffs[0], hits: 0 }] }
    expect(damage(text(bursts(2, off)))).toBeCloseTo(2 * plain, 6)
    db.teamChars.set(ids[2], { conditional: offensive })
    expect(damage(text(bursts(2, { states })))).toBeCloseTo(2 * buffed, 6)
    // the first hits only
    const first = { states, limits: [{ ...rotationBuffs[0], hits: 0.5 }] }
    expect(damage(text(bursts(2, first)))).toBeCloseTo(
      0.5 * buffed + 1.5 * plain,
      6
    )
    // the settings of the team are as they were
    expect(db.teamChars.get(ids[2])!.conditional).toEqual(offensive)
  })

  it('gives buffs of the active character to who is on the field', () => {
    const fixture = teamFixture()
    const { db, teamId, ids } = fixture
    db.teamChars.set(ids[2], { conditional: withMomentum })
    const { loadoutData } = db.teams.get(teamId)!
    const values = (['Mitya', 'Odette'] as const).map((onField, i) => {
      const inFront = [
        loadoutData[i],
        ...loadoutData.filter((_, other) => other !== i),
      ]
      db.teams.set(teamId, { loadoutData: inFront })
      const expected = single(fixture, 0, burst)
      db.teams.set(teamId, { loadoutData })
      imported(fixture, text({ Mitya: [attack(burst, 1, { onField })] }))
      const value = evaluateCurrentTeamTarget(db, teamId, total)
      expect(value).toBeCloseTo(expected, 6)
      return value
    })
    expect(values[0]).toBeGreaterThan(values[1])
    expect(db.teams.get(teamId)!.loadoutData[0]!.teamCharId).toBe(ids[0])
  })

  it('is one formula for the search, along with other targets', async () => {
    const fixture = teamFixture()
    const { db, teamId, ids } = fixture
    db.teamChars.set(ids[2], { conditional: offensive })
    imported(
      fixture,
      text({
        Mitya: [
          attack(burst, 1.5),
          attack(burst, 2, { states: [buff('Valeriy', momentum, '50')] }),
        ],
        Odette: [attack(['normal', '0'], 1, { onField: 'Odette' })],
      })
    )
    for (const [i, slot] of (['sands', 'goblet', 'circlet'] as const).entries())
      db.arts.new({
        setKey: 'GladiatorsFinale',
        slotKey: slot,
        rarity: 5,
        level: 20,
        mainStatKey: slot === 'circlet' ? 'critRate_' : 'atk_',
        substats: [{ key: 'critDMG_', value: 20 + i }],
        location: '',
        lock: false,
      })
    const objective: TeamTargetSpec = {
      expression: '[Team: main] / 20 + [Mitya: dmg]',
    }
    // the formula and the calculator are compared for every team that is shown
    let last: { status: string; objective?: number } | undefined
    for await (const { status, best } of searchTeam(
      exportSearchDatabase(db),
      teamId,
      { objective, constraints: [] },
      { threads: 1, createWorker: hostedWorker }
    ))
      last = { status, objective: best?.value.objective }
    expect(last!.status).toBe('proven')
    expect(last!.objective).toBeGreaterThan(
      evaluateCurrentTeamTarget(db, teamId, objective)
    )
  })

  it('must exist and fit the team', () => {
    const fixture = teamFixture()
    const { db, teamId } = fixture
    expect(() => createTeamEvaluator(db, teamId, total, [])).toThrow(
      'Unknown rotation main'
    )
    const { rotation } = imported(fixture, text({ Mitya: [attack(burst, 1)] }))
    const [moment] = rotation.moments
    const set = (character: 'Mitya' | 'Nefer', path: string[]) => {
      const [{ target }] = moment.hits
      const hits = [{ character, target: { ...target, path } }]
      db.teams.set(teamId, {
        teamRotations: [{ ...rotation, moments: [{ ...moment, hits }] }],
      })
    }
    set('Mitya', ['burst', 'gone'])
    expect(() => createTeamProblem(db, teamId, total, [])).toThrow(
      'Unresolved path burst.gone of Mitya in main'
    )
    set('Nefer', ['burst', 'hit1'])
    expect(() => evaluateCurrentTeamTarget(db, teamId, total)).toThrow(
      'Unknown team member Nefer'
    )
  })
})

describe('the import of a Stellar Optimizer rotation', () => {
  it('refuses anything else', () => {
    const { db, teamId } = teamFixture()
    for (const json of ['', '{}', '[1]', '{"type":"GOOD"}'])
      expect(importStellarRotation(db, teamId, json, 'x')).toBeUndefined()
  })

  it('reports what it leaves out', () => {
    const fixture = teamFixture()
    const { rotation, report } = imported(
      fixture,
      text({
        Mitya: [
          attack(burst, 1, {
            states: [
              buff('Mitya', ['Mitya', 'noSuchBuff'], 'on'),
              buff('Valeriy', momentum, 'noSuchState'),
              buff('Mitya', ['TheWidsith', 'Debut'], 'aria'),
              buff('Nefer', ['Nefer', 'a1VeilStacks'], '3'),
            ],
            talentMultiplier: 1.5,
          }),
          attack(['burst', 'gone'], 2),
          attack(['burst', 'gone'], 1),
        ],
        Nefer: [attack(['skill', 'skillDmg'], 1)],
      })
    )
    expect(report).toMatchObject({
      hits: { Mitya: 1 },
      missingCharacters: ['Nefer'],
      unknownAttacks: [{ character: 'Mitya', path: 'burst.gone', hits: 3 }],
      simplified: [{ field: 'talentMultiplier', hits: 1 }],
    })
    expect(report.unknownBuffs).toEqual([
      { owner: 'Mitya', path: 'Mitya.noSuchBuff' },
      { owner: 'Valeriy', path: momentum.join('.'), value: 'noSuchState' },
    ])
    expect(report.otherWeapons).toEqual([
      { character: 'Mitya', weapon: 'TheWidsith' },
    ])
    expect(rotation).toMatchObject({ name: 'main', time: 20 })
  })

  // Stellar Optimizer has names of its own for what both added separately
  it('knows the other names of the newest characters', () => {
    const fixture = teamFixture()
    const { db, teamId, ids } = fixture
    for (const [i, key] of (['Anastasya', 'Danica'] as const).entries()) {
      const id = db.teamChars.new(key)
      ids[[1, 3][i]] = id
      const { loadoutData } = db.teams.get(teamId)!
      db.teams.set(teamId, {
        loadoutData: loadoutData.map((data, other) =>
          other === [1, 3][i] ? { ...data!, teamCharId: id } : data
        ),
      })
    }
    for (const key of ['Mitya', 'Valeriy', 'Anastasya', 'Danica'] as const)
      db.chars.set(key, {
        key,
        level: 90,
        ascension: 6,
        constellation: 6,
        talent: { auto: 9, skill: 9, burst: 9 },
      })
    const own = (key: string, states: Record<string, string>) =>
      Object.entries(states).map(([name, value]) =>
        buff(key, [key, name], value)
      )
    const states = [
      ...own('Valeriy', {
        offensiveDirective: 'on',
        a0StellarRadianceSc: 'on',
        a4Momentum: '84.5',
        c2Excess: 'on',
      }),
      ...own('Mitya', {
        detectionCore: 'steady',
        gradientBeacons: '3',
        a0StellarRadianceSc: 'on',
      }),
      ...own('Anastasya', {
        blessing: 'love',
        burstActive: 'on',
        accolades: 'loveSeal',
        a0StellarRadianceSc: 'on',
        c6LoveWindow: 'off',
      }),
      ...own('Danica', {
        maidForm: 'battle',
        burstEnhanced: 'on',
        a4Stacks: '0',
        a0StellarRadianceSc: 'on',
        c2SelfToast: '2',
      }),
    ]
    const conditional = {
      Valeriy: {
        chargedOffensive: 'on',
        a0StellarRadianceSc: 'sc',
        a4Momentum: '84.5',
      },
      Mitya: {
        c1Core: 'on',
        c2CoreField: 'on',
        c2CoreType: 'steady',
        a1Beacons: '3',
        a0StellarRadianceSc: 'sc',
      },
      Anastasya: {
        blessing: 'love',
        newWorld: 'on',
        accolades: 'on',
        sealedSelf: 'on',
        c2Skill: 'on',
        a0StellarRadiance: 'sc',
      },
      Danica: {
        form: 'cleaner',
        burst: 'on',
        a0StellarRadianceSc: 'sc',
        c2Chorus: 'on',
      },
    }
    const names = {
      Valeriy: [
        ['skill.dmg', 'skill.skillDmg'],
        ['burst.dmg', 'burst.skillDmg'],
        ['burst.shellDmg', 'burst.shellDmg'],
      ],
      Mitya: [
        ['charged.gradientDmg', 'charged.detonationDmg'],
        ['charged.gradientStellarDmg', 'charged.detonationStellarDmg'],
        ['skill.steadyCoreDmg', 'skill.steadyDmg'],
        ['skill.steadyConsumeDmg', 'skill.steadyConsumptionDmg'],
        ['skill.steadyDetonateDmg', 'skill.steadyDetonationDmg'],
        ['burst.dmg', 'burst.skillDmg'],
      ],
      Anastasya: [
        ['charged.fullyCharged', 'charged.fullyAimed'],
        ['skill.crownDmg', 'skill.crownRadianceDmg'],
        ['skill.crownSc', 'skill.crownScDmg'],
        ['burst.loveDmg', 'burst.newWorldDmg'],
        ['burst.crownSc', 'burst.crownAddlScDmg'],
        ['burst.triumphSc', 'burst.triumphScDmg'],
      ],
      Danica: [
        ['skill.dmg', 'skill.skillDmg'],
        ['skill.entryDmg', 'skill.protectDmg'],
        ['skill.onFieldDmg', 'skill.purgeDmg'],
        ['burst.hit1ScDmg', 'burst.hit1StellarDmg'],
        ['burst.hit5ScDmg', 'burst.hit5StellarDmg'],
      ],
    }
    const damage = (character: string, name: string) => {
      const { report } = imported(
        fixture,
        text({ [character]: [attack(name.split('.'), 1, { states })] })
      )
      expect(report.unknownAttacks).toEqual([])
      expect(report.unknownBuffs).toEqual([])
      return evaluateCurrentTeamTarget(db, teamId, total)
    }
    const members = ['Mitya', 'Anastasya', 'Valeriy', 'Danica'] as const
    // before the settings have the same buffs
    const actual = members.map((key) =>
      names[key].map(([theirs]) => damage(key, theirs))
    )
    const decree = damage('Danica', 'skill.decreeDmg')
    for (const [i, key] of members.entries())
      db.teamChars.set(ids[i], {
        conditional: { [key]: conditional[key] },
      })
    for (const [i, key] of members.entries())
      for (const [j, [, ours]] of names[key].entries()) {
        const expected = single(fixture, i, ours.split('.'))
        expect(expected, ours).toBeGreaterThan(0)
        expect(actual[i][j], ours).toBeCloseTo(expected, 4)
      }
    // an attack there, a buff here
    db.teamChars.set(ids[3], {
      conditional: { Danica: { ...conditional.Danica, c2Edict: 'on' } },
    })
    expect(decree).toBeGreaterThan(actual[3][2])
    expect(decree).toBeCloseTo(single(fixture, 3, ['skill', 'purgeDmg']), 4)

    // the rest has a formula too
    const others = {
      Anastasya: [
        ...[0, 1, 2, 3, 4].flatMap((n) => [`honor${n}Sc`, `honor${n}Ss`]),
        ...[1, 3, 4].map((n) => `honor${n}`),
        'crownSs',
      ].map((name) => `skill.${name}`),
      Danica: [
        ...[0, 1, 2].map((n) => `skill.anchor${n}`),
        'burst.defenseAtk',
        'skill.shield',
        'skill.electroShield',
      ],
      Valeriy: ['skill.shield', 'skill.electroShield'],
    }
    others.Anastasya.push(
      ...[0, 1, 2]
        .flatMap((n) => [`doom${n}Sc`, `doom${n}Ss`])
        .concat([
          'doom1Dmg',
          'crownSs',
          'triumphSs',
          'evernightSc',
          'evernightSs',
        ])
        .map((name) => `burst.${name}`),
      ...['triumphSc', 'triumphSs', 'doom3Sc', 'doom3Ss'].map(
        (name) => `constellation6.${name}`
      )
    )
    for (const [character, list] of Object.entries(others))
      for (const name of list) damage(character, name)
  })
})
