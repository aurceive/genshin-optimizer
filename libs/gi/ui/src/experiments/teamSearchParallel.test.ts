import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { LocalScore } from './teamLocalSearch'
import type { RegionSearchEvent, RegionSearchState } from './teamRegionSearch'
import {
  runTeamSearchInWorkers,
  type TeamSearchPort,
  type TeamSearchStarts,
} from './teamSearchParallel'
import {
  createTeamSearchHost,
  type TeamSearchCommand,
  type TeamSearchReply,
} from './teamSearchWorkerHost'

const database = {
  exportGOOD: () => ({ teamOptimizerCheckpoints: [] }),
} as unknown as ArtCharDatabase
const objective = { teamCharId: 't', customTarget: 'x' }

/**
 * Three items worth 1..3 for one member. Start `seed` ends with the item
 * `ends[seed]`, or finds nothing when it is undefined.
 */
function problem(ends: (string | undefined)[], verified?: string[]) {
  const worth = (id: string) => Number(id.slice(1))
  let seed = -1
  return () =>
    ({
      local: {
        memberCount: 1,
        toAssignment: (assign: string[][]) => ({ t: assign[0] }),
        search: {
          // seeds arrive one by one per worker; the empty start is seed 0
          randomStart: () => [undefined],
          run: async (
            _start: unknown,
            opts: { onRecord: (a: string[][], v: LocalScore) => void }
          ) => {
            const end = ends[++seed % ends.length]
            await new Promise((resolve) => setTimeout(resolve, 1))
            if (!end) return undefined
            const value = { deficit: 0, objective: worth(end) }
            opts.onRecord([[end]], value)
            return { assign: [[end]], value }
          },
        },
      },
      complete: async () => ({
        options: {
          variables: [{ member: 't', slot: 0, candidates: ['a1', 'a2', 'a3'] }],
          setsPossible: () => true,
          verify: ({ t }: Record<string, string[]>) => {
            verified?.push(t[0])
            return { objective: worth(t[0]), constraints: [], feasible: true }
          },
        },
      }),
      // biome-ignore lint/suspicious/noExplicitAny: only what the host reads
    }) as any
}

/** Workers in this thread; messages are copied as between real threads. */
function threads(prepare: ReturnType<typeof problem>) {
  const log: { worker: number; data: TeamSearchCommand }[] = []
  const alive = new Set<number>()
  let created = 0
  const createWorker = (): TeamSearchPort => {
    const worker = created++
    alive.add(worker)
    const port: TeamSearchPort = {
      onmessage: null,
      onerror: null,
      terminate: () => alive.delete(worker),
      postMessage: (data) => {
        log.push({ worker, data })
        const copy = structuredClone(data)
        setTimeout(() => alive.has(worker) && handle(copy), 0)
      },
    }
    const handle = createTeamSearchHost((reply: TeamSearchReply) => {
      const data = structuredClone(reply)
      setTimeout(() => {
        if (alive.has(worker))
          port.onmessage?.({ data } as MessageEvent<TeamSearchReply>)
      }, 0)
    }, prepare)
    return port
  }
  return { createWorker, log, alive, count: () => created }
}

async function collect(
  pool: ReturnType<typeof threads>,
  options: Partial<Parameters<typeof runTeamSearchInWorkers>[4]> = {},
  onEvent?: (event: RegionSearchEvent) => void
) {
  const events: RegionSearchEvent[] = []
  for await (const event of runTeamSearchInWorkers(
    database,
    'team',
    objective,
    [],
    {
      threads: 4,
      maxRegions: 100,
      progressEvery: 1,
      createWorker: pool.createWorker,
      ...options,
    }
  )) {
    events.push(event)
    onEvent?.(event)
  }
  return events
}

describe('team search in workers', () => {
  it('starts the regions from the best team of parallel starts', async () => {
    const verified: string[] = []
    const pool = threads(problem(['a2', 'a3'], verified))
    const starts: TeamSearchStarts[] = []
    const events = await collect(pool, { onStarts: (s) => starts.push(s) })
    expect(pool.count()).toBe(4)
    expect(pool.alive.size).toBe(0)
    expect(events[0].kind).toBe('incumbent')
    expect(events[0].state.best?.assignment).toEqual({ t: ['a3'] })
    expect(events.at(-1)).toMatchObject({
      kind: 'finished',
      reason: 'exhausted',
    })
    expect(verified[0]).toBe('a3')
    expect(starts[0]).toEqual({ prepared: false, finished: 0, agreement: 0 })
    expect(starts.at(-1)).toMatchObject({
      agreement: 3,
      best: { objective: 3, feasible: true },
    })
    // every start is a different seed
    const seeds = pool.log.flatMap(({ data }) =>
      data.command === 'start' ? [data.seed] : []
    )
    expect(new Set(seeds).size).toBe(seeds.length)
  })

  it('uses at least one thread for the starts', async () => {
    const pool = threads(problem(['a1']))
    await collect(pool, { threads: 1 })
    expect(pool.count()).toBe(2)
  })

  it('goes on without a record when no start finds a team', async () => {
    const pool = threads(problem([undefined]))
    const events = await collect(pool)
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(events.at(-1)?.state.best?.assignment).toEqual({ t: ['a3'] })
  })

  it('skips the starts when resuming with a record', async () => {
    const first = await collect(threads(problem(['a1'])), { maxRegions: 1 })
    const resume = first.at(-1)!.state as RegionSearchState
    expect(first.at(-1)!.reason).toBe('budget')
    const pool = threads(problem(['a1']))
    const events = await collect(pool, { resume })
    expect(pool.count()).toBe(1)
    expect(events.at(-1)?.reason).toBe('exhausted')
  })

  it('keeps the record when stopped during the starts', async () => {
    const controller = new AbortController()
    const pool = threads(problem(['a2']))
    const events = await collect(pool, {
      signal: controller.signal,
      onStarts: ({ best }) => best && controller.abort(),
    })
    expect(events.at(-1)?.reason).toBe('cancelled')
    expect(events.at(-1)?.state.best?.assignment).toEqual({ t: ['a2'] })
    expect(events.at(-1)?.state.frontier.length).toBeGreaterThan(0)
    expect(pool.alive.size).toBe(0)
  })

  it('yields nothing when stopped before the first record', async () => {
    const controller = new AbortController()
    const pool = threads(problem(['a2']))
    const events = await collect(pool, {
      signal: controller.signal,
      onStarts: () => controller.abort(),
    })
    expect(events).toEqual([])
    expect(pool.alive.size).toBe(0)
  })

  it('stops the region search on cancellation', async () => {
    const controller = new AbortController()
    const pool = threads(problem(['a1']))
    const events = await collect(pool, { signal: controller.signal }, () =>
      controller.abort()
    )
    expect(events.at(-1)?.kind).toBe('finished')
    expect(pool.alive.size).toBe(0)
  })

  it('reports a failed thread and stops the others', async () => {
    const pool = threads(() => {
      throw new Error('Broken problem')
    })
    await expect(collect(pool)).rejects.toThrow('Broken problem')
    expect(pool.alive.size).toBe(0)
  })
})
