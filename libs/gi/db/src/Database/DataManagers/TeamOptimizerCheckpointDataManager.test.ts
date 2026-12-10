import {
  createTestSandboxStorage,
  DBLocalStorage,
} from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '../ArtCharDatabase'
import type {
  TeamOptimizerCheckpoint,
  TeamRegionCheckpoint,
} from './TeamOptimizerCheckpointDataManager'

const checkpoint = (): TeamOptimizerCheckpoint => ({
  version: 1,
  teamId: 'team_1',
  inputFingerprint: 'snapshot-settings-version',
  algorithm: 'neighborhood-v1',
  config: {
    objective: { teamCharId: 'teamChar_1', customTarget: 'damage' },
    constraints: [
      {
        target: { teamCharId: 'teamChar_1', customTarget: 'fav' },
        minimum: 0.9,
      },
    ],
    options: { maxCandidates: 100, progressEvery: 10, includePairs: true },
  },
  bestAssignment: {
    teamChar_1: allArtifactSlotKeys.map((slot) => `art_${slot}`),
  },
  objective: 42,
  constraintValues: [0.94],
  counts: {
    generated: 5,
    rejected: 1,
    estimated: 4,
    verified: 2,
    infeasible: 1,
  },
  elapsedMs: 125.5,
  firstImprovementMs: 50.25,
  status: 'running',
  timestamp: 123456,
})

describe('TeamOptimizerCheckpointDataManager', () => {
  it('preserves a constructive frontier before the first solution alongside old runs', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const oldId = db.teamOptimizerCheckpoints.new(checkpoint())!
    const region: TeamRegionCheckpoint = {
      version: 2,
      algorithm: 'constructive-regions-v1',
      teamId: 'team_1',
      config: { objective: checkpoint().config.objective, constraints: [] },
      state: {
        domains: 'domain-identity',
        frontier: [
          [
            [0, 3],
            [0, 2],
          ],
        ],
        counts: {
          regions: 1,
          incompatible: 0,
          setRejected: 0,
          verified: 0,
          infeasible: 0,
          maxFixed: 0,
        },
      },
      elapsedMs: 1,
      timestamp: 123,
      status: 'budget',
    }
    const id = db.teamOptimizerCheckpoints.new(region)!
    expect(id).toBeTruthy()
    db.saveStorage()
    const reopened = new ArtCharDatabase(1, storage)
    expect(reopened.teamOptimizerCheckpoints.get(id)).toMatchObject(region)
    expect(reopened.teamOptimizerCheckpoints.get(oldId)).toMatchObject(
      checkpoint()
    )
    const imported = new ArtCharDatabase(1, createTestSandboxStorage())
    imported.importGOOD(reopened.exportGOOD(), false, false, false)
    expect(imported.teamOptimizerCheckpoints.get(id)).toMatchObject(region)
    expect(
      imported.teamOptimizerCheckpoints.set(id, { status: 'exhausted' })
    ).toBe(false)
  })

  it('distinguishes legacy and propagated constructive checkpoints', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const region: TeamRegionCheckpoint = {
      version: 3,
      algorithm: 'constructive-regions-v2',
      teamId: 'team_1',
      config: { objective: checkpoint().config.objective, constraints: [] },
      state: {
        domains: 'domain-identity',
        frontier: [[[0, 3]]],
        counts: {
          regions: 0,
          incompatible: 0,
          setRejected: 0,
          verified: 0,
          infeasible: 0,
          maxFixed: 0,
        },
      },
      elapsedMs: 1,
      timestamp: 123,
      status: 'budget',
    }
    const id = db.teamOptimizerCheckpoints.new(region)
    expect(id).toBeDefined()
    expect(db.teamOptimizerCheckpoints.get(id!)).toMatchObject(region)
    expect(
      db.teamOptimizerCheckpoints.new({
        ...region,
        algorithm: 'constructive-regions-v1',
      })
    ).toBeUndefined()
  })

  it('stores the adaptive strategy separately from old checkpoints', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const region: TeamRegionCheckpoint = {
      version: 4,
      algorithm: 'constructive-regions-v3',
      teamId: 'team_1',
      config: { objective: checkpoint().config.objective, constraints: [] },
      state: {
        domains: 'domain-identity',
        frontier: [[[0, 3]]],
        counts: {
          regions: 0,
          incompatible: 0,
          setRejected: 0,
          verified: 0,
          infeasible: 0,
          maxFixed: 0,
        },
        accounting: { total: '3', checked: '0', excluded: '0', remaining: '3' },
      },
      elapsedMs: 1,
      timestamp: 123,
      status: 'budget',
    }
    const id = db.teamOptimizerCheckpoints.new(region)
    expect(id).toBeDefined()
    expect(db.teamOptimizerCheckpoints.get(id!)).toMatchObject(region)
    expect(
      db.teamOptimizerCheckpoints.new({ ...region, version: 3 })
    ).toBeUndefined()
    expect(
      db.teamOptimizerCheckpoints.new({
        ...region,
        state: {
          ...region.state,
          accounting: {
            total: '3',
            checked: '0',
            excluded: '1',
            remaining: '3',
          },
        },
      })
    ).toBeUndefined()
  })

  it('stores four-piece inference checkpoints without accepting old versions', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const region: TeamRegionCheckpoint = {
      version: 5,
      algorithm: 'constructive-regions-v4',
      teamId: 'team_1',
      config: { objective: checkpoint().config.objective, constraints: [] },
      state: {
        domains: 'domain-identity',
        frontier: [[[0, 3]]],
        counts: {
          regions: 0,
          incompatible: 0,
          setRejected: 0,
          verified: 0,
          infeasible: 0,
          maxFixed: 0,
        },
        accounting: { total: '3', checked: '0', excluded: '0', remaining: '3' },
      },
      elapsedMs: 1,
      timestamp: 123,
      status: 'budget',
    }
    const id = db.teamOptimizerCheckpoints.new(region)
    expect(id).toBeDefined()
    const restored = new ArtCharDatabase(1, db.storage)
    expect(restored.teamOptimizerCheckpoints.get(id!)).toMatchObject(region)
    expect(
      db.teamOptimizerCheckpoints.new({ ...region, version: 4 })
    ).toBeUndefined()
    expect(
      db.teamOptimizerCheckpoints.new({
        ...region,
        algorithm: 'constructive-regions-v3',
      })
    ).toBeUndefined()
    expect(
      db.teamOptimizerCheckpoints.new({
        ...region,
        state: { ...region.state, accounting: undefined },
      })
    ).toBeUndefined()
  })

  it('creates distinct runs, updates, reconstructs, saves, and round-trips GOOD', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const first = db.teamOptimizerCheckpoints.new(checkpoint())!
    const second = db.teamOptimizerCheckpoints.new(checkpoint())!
    expect(first).not.toBe(second)
    expect(
      db.teamOptimizerCheckpoints.set(first, {
        objective: 50,
        status: 'budget',
      })
    ).toBe(true)
    db.saveStorage()

    const reconstructed = new ArtCharDatabase(1, storage)
    expect(reconstructed.teamOptimizerCheckpoints.get(first)).toMatchObject({
      ...checkpoint(),
      objective: 50,
      status: 'budget',
      id: first,
    })
    expect(reconstructed.teamOptimizerCheckpoints.get(second)).toMatchObject(
      checkpoint()
    )

    const exported = reconstructed.exportGOOD()
    expect(exported.teamOptimizerCheckpoints).toHaveLength(2)
    const imported = new ArtCharDatabase(1, createTestSandboxStorage())
    imported.importGOOD(exported, false, false, false)
    expect(imported.teamOptimizerCheckpoints.entries).toEqual(
      reconstructed.teamOptimizerCheckpoints.entries
    )
    imported.clear()
    expect(imported.teamOptimizerCheckpoints.keys).toHaveLength(0)
  })

  it('rejects invalid complete and partial values without changing the incumbent', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const manager = db.teamOptimizerCheckpoints
    const id = manager.new(checkpoint())!
    const invalidValues: unknown[] = [
      { ...checkpoint(), version: 2 },
      { ...checkpoint(), inputFingerprint: '' },
      { ...checkpoint(), objective: Number.POSITIVE_INFINITY },
      { ...checkpoint(), objective: Number.NaN },
      { ...checkpoint(), constraintValues: [Number.POSITIVE_INFINITY] },
      { ...checkpoint(), constraintValues: [] },
      {
        ...checkpoint(),
        config: {
          ...checkpoint().config,
          constraints: [
            { target: checkpoint().config.objective, minimum: Number.NaN },
          ],
        },
      },
      {
        ...checkpoint(),
        config: {
          ...checkpoint().config,
          options: { ...checkpoint().config.options, maxCandidates: 0 },
        },
      },
      {
        ...checkpoint(),
        config: {
          ...checkpoint().config,
          options: { ...checkpoint().config.options, progressEvery: 1.5 },
        },
      },
      {
        ...checkpoint(),
        config: {
          ...checkpoint().config,
          options: { ...checkpoint().config.options, includePairs: 'yes' },
        },
      },
      {
        ...checkpoint(),
        config: {
          ...checkpoint().config,
          objective: { teamCharId: 'missing', customTarget: 'damage' },
        },
      },
      { ...checkpoint(), counts: { ...checkpoint().counts, verified: -1 } },
      { ...checkpoint(), counts: { ...checkpoint().counts, generated: 1.5 } },
      { ...checkpoint(), elapsedMs: -1 },
      { ...checkpoint(), elapsedMs: Number.NaN },
      { ...checkpoint(), elapsedMs: Number.POSITIVE_INFINITY },
      { ...checkpoint(), elapsedMs: undefined },
      { ...checkpoint(), firstImprovementMs: -1 },
      { ...checkpoint(), firstImprovementMs: Number.NaN },
      { ...checkpoint(), firstImprovementMs: Number.POSITIVE_INFINITY },
      { ...checkpoint(), firstImprovementMs: 125.6 },
      { ...checkpoint(), status: 'complete' },
      { ...checkpoint(), status: 'failed' },
      { ...checkpoint(), status: 'failed', failureMessage: '' },
      { ...checkpoint(), status: 'running', failureMessage: 'failure' },
      { ...checkpoint(), timestamp: Number.POSITIVE_INFINITY },
      { ...checkpoint(), bestAssignment: {} },
      { ...checkpoint(), bestAssignment: { x: ['art_1'] } },
      { ...checkpoint(), bestAssignment: { x: Array(5).fill('art_1') } },
      { ...checkpoint(), inventory: [{ id: 'secret' }] },
    ]
    for (const value of invalidValues) {
      expect(manager.new(value as TeamOptimizerCheckpoint)).toBeUndefined()
      expect(manager.set(id, value as TeamOptimizerCheckpoint)).toBe(false)
    }
    expect(manager.set(id, { objective: Number.NaN })).toBe(false)
    expect(manager.get(id)).toMatchObject(checkpoint())
    expect(manager.keys).toEqual([id])
    expect(
      JSON.stringify(db.exportGOOD().teamOptimizerCheckpoints)
    ).not.toContain('inventory')
  })

  it('accepts zero, equal, and absent improvement timings', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const manager = db.teamOptimizerCheckpoints
    const id = manager.new({
      ...checkpoint(),
      elapsedMs: 0,
      firstImprovementMs: 0,
    })!
    expect(manager.set(id, { elapsedMs: 1.5, firstImprovementMs: 1.5 })).toBe(
      true
    )
    expect(manager.set(id, { elapsedMs: 1 })).toBe(false)
    expect(manager.set(id, { firstImprovementMs: undefined })).toBe(true)
    expect(manager.set(id, { elapsedMs: 0 })).toBe(true)
    const imported = new ArtCharDatabase(1, createTestSandboxStorage())
    imported.importGOOD(db.exportGOOD(), false, false, false)
    expect(imported.teamOptimizerCheckpoints.get(id)).toMatchObject({
      elapsedMs: 0,
    })
    const restored = imported.teamOptimizerCheckpoints.get(id)
    if (restored?.version !== 1)
      throw new Error('Unexpected checkpoint version')
    expect(restored.firstImprovementMs).toBeUndefined()
  })

  it('preserves malformed and unknown storage and never reuses or overwrites their IDs', () => {
    const storage = createTestSandboxStorage()
    const seed = new ArtCharDatabase(1, storage)
    seed.saveStorage()
    const malformed = 'teamOptimizerCheckpoint_0'
    const unknown = 'teamOptimizerCheckpoint_1'
    storage.setString(malformed, '{broken')
    storage.set(unknown, { ...checkpoint(), version: 2 })
    const unknownRaw = storage.getString(unknown)
    const db = new ArtCharDatabase(1, storage)
    const manager = db.teamOptimizerCheckpoints
    expect(manager.keys).toHaveLength(0)
    expect(manager.set(malformed, checkpoint())).toBe(false)
    expect(manager.set(unknown, checkpoint())).toBe(false)
    expect(() => manager.getStorage(malformed)).toThrow('Malformed JSON')
    expect(manager.invalidStorageEntries).toEqual([
      { key: malformed, error: 'Malformed JSON' },
      { key: unknown, error: 'Invalid checkpoint schema' },
    ])
    expect(manager.new(checkpoint())).toBe('teamOptimizerCheckpoint_2')
    db.saveStorage()
    db.clear()
    expect(storage.getString(malformed)).toBe('{broken')
    expect(storage.getString(unknown)).toBe(unknownRaw)
  })

  it('records failure with a message and persists it through GOOD', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const id = db.teamOptimizerCheckpoints.new(checkpoint())!
    expect(db.teamOptimizerCheckpoints.set(id, { status: 'failed' })).toBe(
      false
    )
    expect(
      db.teamOptimizerCheckpoints.set(id, {
        status: 'failed',
        failureMessage: 'calculator failed',
      })
    ).toBe(true)
    const copy = new ArtCharDatabase(1, createTestSandboxStorage())
    copy.importGOOD(db.exportGOOD(), false, false, false)
    expect(copy.teamOptimizerCheckpoints.get(id)).toMatchObject({
      status: 'failed',
      failureMessage: 'calculator failed',
    })
  })

  it('preserves and reports malformed JSON in local storage', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const storage = new DBLocalStorage(window.localStorage)
    const db = new ArtCharDatabase(1, storage)
    const key = 'teamOptimizerCheckpoint_999'
    storage.setString(key, '{bad')
    const reopened = new ArtCharDatabase(1, storage)
    expect(
      reopened.teamOptimizerCheckpoints.invalidStorageEntries
    ).toContainEqual({ key, error: 'Malformed JSON' })
    expect(warning).toHaveBeenCalledWith(
      'Invalid team optimizer checkpoints preserved in storage:',
      expect.arrayContaining([{ key, error: 'Malformed JSON' }])
    )
    expect(() => reopened.teamOptimizerCheckpoints.getStorage(key)).toThrow()
    expect(storage.getString(key)).toBe('{bad')
    storage.remove(key)
    db.clearStorage()
    warning.mockRestore()
  })

  it('swaps stores and refuses a swap that would overwrite corrupt data', () => {
    const storageA = createTestSandboxStorage()
    const storageB = createTestSandboxStorage()
    const a = new ArtCharDatabase(1, storageA)
    const b = new ArtCharDatabase(2, storageB)
    const id = a.teamOptimizerCheckpoints.new(checkpoint())!
    a.swapStorage(b)
    expect(
      new ArtCharDatabase(1, storageB).teamOptimizerCheckpoints.get(id)
    ).toMatchObject(checkpoint())
    expect(storageA.getString(id)).toBeUndefined()

    storageA.setString(id, '{bad')
    expect(() => a.swapStorage(b)).toThrow(
      'Cannot overwrite invalid team optimizer checkpoint'
    )
    expect(storageA.getString(id)).toBe('{bad')
    expect(storageB.getString(id)).toBeDefined()
    expect(a.teamOptimizerCheckpoints.get(id)).toMatchObject(checkpoint())
  })

  it('rejects incomplete or corrupt imports, including updates to existing runs', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const id = db.teamOptimizerCheckpoints.new(checkpoint())!
    const good = db.exportGOOD()
    const excessive = {
      ...checkpoint(),
      id: 'teamOptimizerCheckpoint_4',
      rawInventory: [],
    }
    good.teamOptimizerCheckpoints = [
      { id, objective: 99 } as TeamOptimizerCheckpoint & { id: string },
      {
        ...checkpoint(),
        id: 'teamOptimizerCheckpoint_3',
        objective: Number.POSITIVE_INFINITY,
      },
      excessive,
      {
        ...checkpoint(),
        id: 'teamOptimizerCheckpoint_5',
        config: {
          ...checkpoint().config,
          options: {
            maxCandidates: 100,
            progressEvery: 0,
            includePairs: false,
          },
        },
      },
      {
        ...checkpoint(),
        id: 'teamOptimizerCheckpoint_6',
        firstImprovementMs: 200,
      },
    ]
    db.importGOOD(good, false, false, false)
    expect(db.teamOptimizerCheckpoints.keys).toEqual([id])
    expect(db.teamOptimizerCheckpoints.get(id)).toMatchObject(checkpoint())
  })
})
