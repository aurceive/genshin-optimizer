import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '../ArtCharDatabase'
import type { TeamOptResult } from './TeamOptResultDataManager'

describe('team optimizer results', () => {
  const storage = new SandboxStorage(undefined, 'go')
  let database = new ArtCharDatabase(1, storage)
  let teamId = ''
  const result = (timestamp = 1): TeamOptResult => ({
    teamId,
    config: {
      objective: { expression: '[Mitya: DMG]' },
      constraints: [
        { target: { teamCharId: 'a', customTarget: 'ER' }, minimum: 1.8 },
        { target: { expression: '' }, minimum: 0 },
      ],
      assumedLevel: 20,
      plot: { teamCharId: 'a', customTarget: 'ER' },
    },
    status: 'stopped',
    best: {
      assignment: { a: ['1', '2', '3', '4', '5'] },
      value: { objective: 10, constraints: [2, 0] },
    },
    limit: 12,
    curve: {
      points: [
        {
          assignment: { a: ['1', '2', '3', '4', '5'] },
          value: { objective: 10, constraints: [2, 0] },
          stat: 2,
          proven: true,
        },
      ],
      done: 1,
      total: 16,
      maximumProven: false,
    },
    elapsedMs: 100,
    timestamp,
  })

  beforeEach(() => {
    storage.clear()
    database = new ArtCharDatabase(1, storage)
    teamId = database.teams.new()
  })

  test('survive a reload and an export', () => {
    const id = database.teamOptResults.new(result())
    database = new ArtCharDatabase(1, storage)
    expect(database.teamOptResults.get(id)).toMatchObject(result())

    const good = JSON.parse(JSON.stringify(database.exportGOOD()))
    const copy = new ArtCharDatabase(2, new SandboxStorage(undefined, 'go'))
    copy.importGOOD(good, false, false, true)
    expect(copy.teamOptResults.get(id)).toMatchObject(result())
  })

  test('drop what cannot be read', () => {
    const id = database.teamOptResults.new(result())
    storage.set(id, { ...result(), status: 'exhausted' })
    database = new ArtCharDatabase(1, storage)
    expect(database.teamOptResults.keys).toEqual([])
    expect(storage.keys).not.toContain(id)
  })

  test('keep the latest ones, and none of a removed team', () => {
    for (let i = 0; i < 40; i++) database.teamOptResults.new(result(i))
    const kept = database.teamOptResults.values
    expect(kept.length).toBe(30)
    expect(Math.min(...kept.map(({ timestamp }) => timestamp))).toBe(10)
    database.teams.remove(teamId)
    expect(database.teamOptResults.values).toEqual([])
  })

  test('team targets and settings are stored with the team', () => {
    const teamTargets = [{ name: 'sum', expression: '[Mitya: DMG] * 2' }]
    const teamOptimize = {
      objective: { teamTarget: 'sum' },
      constraints: [
        { target: { character: 'Mitya' as const, target: 'ER' }, minimum: 1 },
        {},
      ],
      assumedLevel: 16,
      plot: { character: 'Mitya' as const, target: 'ER' },
    }
    database.teams.set(teamId, { teamTargets, teamOptimize })
    database = new ArtCharDatabase(1, storage)
    expect(database.teams.get(teamId)).toMatchObject({
      teamTargets,
      teamOptimize,
    })
    database.teams.set(teamId, {
      teamTargets: [{ name: 1 }],
      teamOptimize: {
        objective: { character: 'Nobody', target: 'ER' },
        constraints: [{ target: {}, minimum: Number.NaN }],
        assumedLevel: 21,
        plot: { target: 'ER' },
      },
    } as never)
    expect(database.teams.get(teamId)).toMatchObject({
      teamTargets: [],
      teamOptimize: { constraints: [{}] },
    })
    expect(database.teams.get(teamId)!.teamOptimize!.assumedLevel).toBe(
      undefined
    )
    expect(database.teams.get(teamId)!.teamOptimize!.plot).toBe(undefined)
  })

  test('the artifact filters of a team are stored, valid and not shared', () => {
    const defaults = {
      levelLow: 20,
      levelHigh: 20,
      excludedLocations: [],
      artExclusion: [],
      useExcludedArts: false,
    }
    expect(database.teams.getArtifactFilters(teamId)).toEqual(defaults)
    database.chars.set('Sucrose', { key: 'Sucrose', level: 1 })
    const id = database.arts.new({
      setKey: 'WanderersTroupe',
      slotKey: 'flower',
      rarity: 5,
      level: 0,
      mainStatKey: 'hp',
      substats: [],
      location: '',
      lock: false,
    })
    database.teams.set(teamId, {
      teamOptimize: {
        constraints: [],
        artifactFilters: {
          levelLow: 8,
          levelHigh: 4,
          excludedLocations: ['Sucrose', 'Iansan'],
          artExclusion: [id, id, 'missing'],
          useExcludedArts: true,
        },
      },
    })
    database = new ArtCharDatabase(1, storage)
    expect(database.teams.getArtifactFilters(teamId)).toEqual({
      levelLow: 4,
      levelHigh: 4,
      excludedLocations: ['Sucrose'],
      artExclusion: [id],
      useExcludedArts: true,
    })
    const imported = database.teams.import(database.teams.export(teamId, []))
    expect(database.teams.getArtifactFilters(imported)).toEqual({
      ...defaults,
      levelLow: 4,
      levelHigh: 4,
    })
  })

  test('what the upgrades of a team look at is stored and valid', () => {
    const defaults = {
      upOptReshape: false,
      upOptReshapeRolls: 2,
      upOptDefine: false,
      upOptDefineSubstats: [],
    }
    expect(database.teams.getUpOptCraft(teamId)).toEqual(defaults)
    database.teams.set(teamId, {
      teamOptimize: {
        constraints: [],
        upOptCraft: {
          upOptReshape: true,
          upOptReshapeRolls: 9,
          upOptDefine: true,
          upOptDefineSubstats: ['critRate_', 'cryo_dmg_', 'critDMG_'],
        },
      },
    } as never)
    database = new ArtCharDatabase(1, storage)
    const craft = {
      upOptReshape: true,
      upOptReshapeRolls: 4,
      upOptDefine: true,
      upOptDefineSubstats: ['critRate_', 'critDMG_'],
    }
    expect(database.teams.getUpOptCraft(teamId)).toEqual(craft)
    const imported = database.teams.import(database.teams.export(teamId, []))
    expect(database.teams.getUpOptCraft(imported)).toEqual(craft)
  })

  test('rotations are stored with the team', () => {
    const buff = {
      owner: 'Mitya' as const,
      path: ['Mitya', 'a1Beacons'] as [string, string],
      value: '1',
    }
    const target = {
      weight: 0.5,
      path: ['burst', 'skillDmg'],
      hitMode: 'avgHit' as const,
      bonusStats: {},
      description: '',
    }
    const rotation = {
      name: 'main',
      time: 20,
      buffs: [buff],
      moments: [
        { buffs: [0], hits: [{ character: 'Mitya' as const, target }] },
      ],
    }
    database.teams.set(teamId, {
      teamRotations: [
        rotation,
        { ...rotation, time: 10 },
        { ...rotation, name: '  [a: b]  ' },
        { ...rotation, name: 'bad buff', buffs: [] },
        { ...rotation, name: '[]' },
      ],
    })
    database = new ArtCharDatabase(1, storage)
    expect(database.teams.get(teamId)!.teamRotations).toEqual([
      rotation,
      { ...rotation, name: 'a: b' },
    ])
    database.teams.set(teamId, { teamRotations: [] })
    expect(database.teams.get(teamId)).not.toHaveProperty('teamRotations')
  })
})
