import {
  createTestSandboxStorage,
  DBLocalStorage,
} from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '../ArtCharDatabase'
import type { TeamRegionCheckpoint } from './TeamOptimizerCheckpointDataManager'

const objective = { teamCharId: 'teamChar_1', customTarget: 'damage' }
const memberIds = ['teamChar_1', 'teamChar_2', 'teamChar_3', 'teamChar_4']

type RunningCheckpoint = Exclude<TeamRegionCheckpoint, { status: 'failed' }>

const checkpoint = (): RunningCheckpoint => ({
  version: 6,
  algorithm: 'constructive-regions-v5',
  teamId: 'team_1',
  config: {
    objective,
    constraints: [{ target: objective, minimum: 0.9 }],
  },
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
      verified: 1,
      infeasible: 0,
      maxFixed: 0,
    },
    accounting: { total: '7', checked: '1', excluded: '0', remaining: '6' },
    best: {
      assignment: Object.fromEntries(
        memberIds.map((id) => [
          id,
          allArtifactSlotKeys.map((slot) => `${id}_${slot}`),
        ])
      ),
      evaluation: { objective: 42, constraints: [0.94], feasible: true },
    },
  },
  elapsedMs: 125.5,
  timestamp: 123456,
  status: 'running',
})

describe('TeamOptimizerCheckpointDataManager', () => {
  it('stores a frontier before the first solution and round-trips it', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const { best: _best, ...state } = checkpoint().state
    const region: TeamRegionCheckpoint = {
      ...checkpoint(),
      state: {
        ...state,
        counts: { ...state.counts, verified: 0 },
        accounting: { total: '7', checked: '0', excluded: '1', remaining: '6' },
      },
      status: 'budget',
    }
    const id = db.teamOptimizerCheckpoints.new(region)!
    expect(id).toBeTruthy()
    db.saveStorage()
    const reopened = new ArtCharDatabase(1, storage)
    expect(reopened.teamOptimizerCheckpoints.get(id)).toMatchObject(region)
    const imported = new ArtCharDatabase(1, createTestSandboxStorage())
    imported.importGOOD(reopened.exportGOOD(), false, false, false)
    expect(imported.teamOptimizerCheckpoints.get(id)).toMatchObject(region)
    // an exhausted search cannot keep a frontier
    expect(
      imported.teamOptimizerCheckpoints.set(id, { status: 'exhausted' })
    ).toBe(false)
  })

  it('prunes the oldest saved searches to fit the storage budget', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const ids = [1, 2, 3, 4].map(
      (n) => db.teamOptimizerCheckpoints.new({ ...checkpoint(), timestamp: n })!
    )
    const size = db.teamOptimizerCheckpoints.storedSize(ids[0])
    expect(size).toBeGreaterThan(0)
    // room for two runs plus a reserve: the two newest stay
    expect(
      db.teamOptimizerCheckpoints.prune(undefined, 10, 2 * size + 10)
    ).toEqual([ids[1], ids[0]])
    expect([...db.teamOptimizerCheckpoints.keys].sort()).toEqual(
      [ids[2], ids[3]].sort()
    )
    // the kept run survives even when it is the oldest; the count limit applies
    expect(db.teamOptimizerCheckpoints.prune(ids[2], 0, 1e9, 1)).toEqual([
      ids[3],
    ])
    expect(db.teamOptimizerCheckpoints.keys).toEqual([ids[2]])
    expect(storage.getString(ids[3])).toBeUndefined()
  })

  it('keeps the bounds of open regions, one per region', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const { state } = checkpoint()
    const id = db.teamOptimizerCheckpoints.new({
      ...checkpoint(),
      state: { ...state, bounds: [50] },
    })!
    expect(id).toBeTruthy()
    const reopened = new ArtCharDatabase(1, storage)
    expect(reopened.teamOptimizerCheckpoints.get(id)?.state.bounds).toEqual([
      50,
    ])
    for (const bounds of [[], [50, 60], [Number.POSITIVE_INFINITY]])
      expect(
        db.teamOptimizerCheckpoints.set(id, { state: { ...state, bounds } })
      ).toBe(false)
  })

  it('notices an entry damaged after it was written', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const id = db.teamOptimizerCheckpoints.new(checkpoint())!
    expect(db.teamOptimizerCheckpoints.set(id, { timestamp: 200 })).toBe(true)
    storage.setString(id, '{"version":6}')
    expect(db.teamOptimizerCheckpoints.set(id, { timestamp: 300 })).toBe(false)
    expect(storage.getString(id)).toBe('{"version":6}')
  })

  it('accepts team expression targets and round-trips them', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const expression = {
      expression: '[A: damage] * threshold([B: fav], 0.9, 1, 0)',
    }
    const region: TeamRegionCheckpoint = {
      ...checkpoint(),
      config: {
        objective: expression,
        constraints: [{ target: expression, minimum: 1 }],
      },
    }
    const id = db.teamOptimizerCheckpoints.new(region)!
    expect(id).toBeTruthy()
    db.saveStorage()
    expect(
      new ArtCharDatabase(1, storage).teamOptimizerCheckpoints.get(id)
    ).toMatchObject(region)
    // a target is either a member target or an expression, not both
    expect(
      db.teamOptimizerCheckpoints.new({
        ...region,
        config: {
          objective: { ...objective, ...expression },
          constraints: [],
        },
      } as unknown as TeamRegionCheckpoint)
    ).toBeFalsy()
  })

  it('creates distinct runs, updates, reconstructs, saves, and round-trips GOOD', () => {
    const storage = createTestSandboxStorage()
    const db = new ArtCharDatabase(1, storage)
    const first = db.teamOptimizerCheckpoints.new(checkpoint())!
    const second = db.teamOptimizerCheckpoints.new(checkpoint())!
    expect(first).not.toBe(second)
    expect(
      db.teamOptimizerCheckpoints.set(first, {
        elapsedMs: 200,
        status: 'budget',
      })
    ).toBe(true)
    db.saveStorage()

    const reconstructed = new ArtCharDatabase(1, storage)
    expect(reconstructed.teamOptimizerCheckpoints.get(first)).toMatchObject({
      ...checkpoint(),
      elapsedMs: 200,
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

  it('rejects invalid complete and partial values without changing the run', () => {
    const db = new ArtCharDatabase(1, createTestSandboxStorage())
    const manager = db.teamOptimizerCheckpoints
    const id = manager.new(checkpoint())!
    const base = checkpoint()
    const withState = (state: Partial<TeamRegionCheckpoint['state']>) => ({
      ...base,
      state: { ...base.state, ...state },
    })
    const invalidValues: unknown[] = [
      { ...base, version: 5 },
      { ...base, algorithm: 'constructive-regions-v4' },
      { ...base, teamId: '' },
      withState({ accounting: undefined }),
      withState({
        accounting: { total: '7', checked: '1', excluded: '1', remaining: '6' },
      }),
      withState({
        accounting: { total: '7', checked: '0', excluded: '1', remaining: '6' },
      }),
      withState({ counts: { ...base.state.counts, verified: -1 } }),
      withState({ counts: { ...base.state.counts, regions: 1.5 } }),
      withState({
        best: {
          ...base.state.best!,
          evaluation: {
            objective: Number.NaN,
            constraints: [1],
            feasible: true,
          },
        },
      }),
      withState({
        best: {
          ...base.state.best!,
          evaluation: { objective: 1, constraints: [], feasible: true },
        },
      }),
      withState({
        best: {
          ...base.state.best!,
          evaluation: { objective: 1, constraints: [1], feasible: false },
        },
      }),
      withState({
        best: {
          ...base.state.best!,
          assignment: {
            ...base.state.best!.assignment,
            teamChar_2: base.state.best!.assignment['teamChar_1'],
          },
        },
      }),
      {
        ...base,
        config: {
          ...base.config,
          constraints: [{ target: objective, minimum: Number.NaN }],
        },
      },
      { ...base, elapsedMs: -1 },
      { ...base, elapsedMs: Number.POSITIVE_INFINITY },
      { ...base, status: 'complete' },
      { ...base, status: 'failed' },
      { ...base, status: 'failed', failureMessage: '' },
      { ...base, status: 'running', failureMessage: 'failure' },
      { ...base, status: 'exhausted' },
      { ...base, timestamp: Number.POSITIVE_INFINITY },
      { ...base, inventory: [{ id: 'secret' }] },
    ]
    for (const value of invalidValues) {
      expect(manager.new(value as TeamRegionCheckpoint)).toBeUndefined()
      expect(manager.set(id, value as TeamRegionCheckpoint)).toBe(false)
    }
    expect(manager.set(id, { elapsedMs: Number.NaN })).toBe(false)
    expect(manager.get(id)).toMatchObject(checkpoint())
    expect(manager.keys).toEqual([id])
    expect(
      JSON.stringify(db.exportGOOD().teamOptimizerCheckpoints)
    ).not.toContain('inventory')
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
    good.teamOptimizerCheckpoints = [
      { id, elapsedMs: 99 } as TeamRegionCheckpoint & { id: string },
      {
        ...checkpoint(),
        id: 'teamOptimizerCheckpoint_3',
        elapsedMs: Number.POSITIVE_INFINITY,
      },
      { ...checkpoint(), id: 'teamOptimizerCheckpoint_4', rawInventory: [] },
      { ...checkpoint(), id: 'teamOptimizerCheckpoint_5', status: 'exhausted' },
    ] as (TeamRegionCheckpoint & { id: string })[]
    db.importGOOD(good, false, false, false)
    expect(db.teamOptimizerCheckpoints.keys).toEqual([id])
    expect(db.teamOptimizerCheckpoints.get(id)).toMatchObject(checkpoint())
  })
})
