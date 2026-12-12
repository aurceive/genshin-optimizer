import { createTestSandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { runPersistedConstructiveTeamSearch } from './teamConstructivePersisted'
import type { RegionSearchEvent } from './teamRegionSearch'

const members = ['a', 'b', 'c', 'd']
const objective = { teamCharId: 'a', customTarget: 'damage' }

/** A state whose best team has this value. */
const state = (value: number): RegionSearchEvent['state'] => ({
  domains: 'domains',
  frontier: [[[0, 5]]],
  bounds: [1000],
  counts: {
    regions: 1,
    incompatible: 0,
    setRejected: 0,
    verified: 0,
    infeasible: 0,
    maxFixed: 0,
  },
  accounting: { total: '5', checked: '0', excluded: '0', remaining: '5' },
  best: {
    assignment: Object.fromEntries(
      members.map((id) => [id, allArtifactSlotKeys.map((s) => `${id}_${s}`)])
    ),
    evaluation: { objective: value, constraints: [], feasible: true },
  },
})

describe('saving a running team search', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** Runs the events 100 ms apart, with saves that take 400 ms each. */
  async function run(events: RegionSearchEvent[]) {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const database = new ArtCharDatabase(1, createTestSandboxStorage())
    const checkpoints = database.teamOptimizerCheckpoints
    const saved: (number | undefined)[] = []
    const set = checkpoints.set.bind(checkpoints)
    vi.spyOn(checkpoints, 'set').mockImplementation((key, value) => {
      now += 400
      const done = set(key, value)
      saved.push(checkpoints.get(key)?.state.best?.evaluation.objective)
      return done
    })
    async function* search() {
      for (const event of events) {
        now += 100
        yield event
      }
    }
    let runId = ''
    for await (const event of runPersistedConstructiveTeamSearch(
      database,
      'team',
      objective,
      [],
      { search }
    ))
      runId = event.runId
    return { saved, last: checkpoints.get(runId) }
  }

  it('saves a burst of records at intervals, and always the last state', async () => {
    const records = Array.from(
      { length: 100 },
      (_, i): RegionSearchEvent => ({ kind: 'incumbent', state: state(i) })
    )
    const { saved, last } = await run([
      ...records,
      { kind: 'finished', state: state(99), reason: 'cancelled' },
    ])
    expect(saved[0]).toBe(0)
    expect(saved.length).toBeGreaterThan(2)
    expect(saved.length).toBeLessThan(6)
    expect(last).toMatchObject({
      status: 'cancelled',
      state: { best: { evaluation: { objective: 99 } } },
    })
  })

  it('saves a postponed record with the progress that follows', async () => {
    const { saved } = await run([
      { kind: 'incumbent', state: state(1) },
      { kind: 'incumbent', state: state(2) },
      ...Array.from(
        { length: 60 },
        (): RegionSearchEvent => ({ kind: 'progress', state: state(2) })
      ),
      { kind: 'finished', state: state(2), reason: 'cancelled' },
    ])
    expect(saved).toEqual([1, 2, 2])
  })
})
