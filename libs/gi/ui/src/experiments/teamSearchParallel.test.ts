import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { createFrontSearch } from './teamFrontSearch'
import type { LocalScore } from './teamLocalSearch'
import {
  type RegionSearchEvent,
  type RegionSearchOptions,
  type RegionSearchState,
  searchTeamRegions,
} from './teamRegionSearch'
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

type FrontSearch = NonNullable<ReturnType<typeof createFrontSearch>>

const database = {
  exportGOOD: () => ({ teamOptimizerCheckpoints: [] }),
} as unknown as ArtCharDatabase
const objective = { teamCharId: 't', customTarget: 'x' }

/**
 * One member with `slots` slots of `items` items each, worth 1, 2, … times a
 * weight of the slot; the last item everywhere is the best team. Start `seed`
 * ends with the item number `ends[seed]` in every slot, or finds nothing when
 * it is undefined.
 */
function problem(
  ends: (number | undefined)[],
  {
    slots = 1,
    items = 3,
    startMs = 1,
    loose = 0,
    fronts,
  }: {
    slots?: number
    items?: number
    startMs?: number
    loose?: number
    fronts?: FrontSearch
  } = {}
) {
  const worth = (id: string) => {
    const [slot, item] = id.slice(1).split('_').map(Number)
    return item * (slot + 1)
  }
  const variables = Array.from({ length: slots }, (_, slot) => ({
    member: 't',
    slot,
    candidates: Array.from({ length: items }, (_, j) => `a${slot}_${j + 1}`),
  }))
  const evaluate = ({ t }: Record<string, string[]>) => ({
    objective: t.reduce((sum, id) => sum + worth(id), 0),
    constraints: [],
    feasible: true,
  })
  const highest = (domains: readonly (readonly string[])[]) =>
    domains.map((domain) => Math.max(...domain.map(worth)))
  const options: Omit<RegionSearchOptions, 'maxRegions'> = {
    variables,
    context: 'test',
    setsPossible: () => true,
    trackCartesian: true,
    verify: evaluate,
    candidateBounds: (domains) => {
      const tops = highest(domains)
      const total = tops.reduce((a, b) => a + b, 0)
      return domains.map(
        (domain, i) =>
          new Map(domain.map((id) => [id, total - tops[i] + worth(id) + loose]))
      )
    },
  }
  let seed = -1
  const prepare = () => {
    const teamOf = (item: number) =>
      variables.map(({ candidates }) => candidates[item - 1])
    return {
      evaluator: { evaluate },
      local: {
        memberCount: 1,
        toAssignment: (assign: string[][]) => ({ t: assign[0] }),
        search: {
          randomStart: () => [undefined],
          run: async (
            _start: unknown,
            opts: { onRecord: (a: string[][], v: LocalScore) => void }
          ) => {
            const end = ends[++seed % ends.length]
            await new Promise((resolve) => setTimeout(resolve, startMs))
            if (!end) return undefined
            const team = teamOf(end)
            const value = {
              deficit: 0,
              objective: evaluate({ t: team }).objective,
            }
            opts.onRecord([team], value)
            return { assign: [team], value }
          },
        },
      },
      initialState: async (resume?: RegionSearchState) => {
        const stopped = new AbortController()
        stopped.abort()
        for await (const event of searchTeamRegions({
          ...options,
          resume,
          signal: stopped.signal,
        }))
          if (event.kind === 'finished') return event.state
        throw new Error('No state')
      },
      complete: async () => ({ options }),
      ...(fronts && { fronts: () => fronts }),
      // biome-ignore lint/suspicious/noExplicitAny: only what the host reads
    } as any
  }
  return {
    prepare,
    best: evaluate({ t: teamOf(variables, items) }).objective,
  }
}
const teamOf = (variables: { candidates: string[] }[], item: number) =>
  variables.map(({ candidates }) => candidates[item - 1])

/** Workers in this thread; messages are copied as between real threads. */
function threads(prepare: ReturnType<typeof problem>['prepare']) {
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
  const commands = <C extends TeamSearchCommand['command']>(command: C) =>
    log.flatMap(({ data }) =>
      data.command === command
        ? [data as Extract<TeamSearchCommand, { command: C }>]
        : []
    )
  return { createWorker, alive, count: () => created, log, commands }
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
    { threads: 4, createWorker: pool.createWorker, ...options }
  )) {
    const { frontier, bounds, accounting } = event.state
    // every saved state covers exactly what was not yet decided
    expect(bounds).toHaveLength(frontier.length)
    expect(
      frontier.reduce(
        (sum, region) =>
          sum + region.reduce((size, [from, to]) => size * (to - from), 1),
        0
      )
    ).toBe(Number(accounting!.remaining))
    expect(
      Number(accounting!.checked) +
        Number(accounting!.excluded) +
        Number(accounting!.remaining)
    ).toBe(Number(accounting!.total))
    events.push(event)
    onEvent?.(event)
  }
  expect(pool.alive.size).toBe(0)
  return events
}

describe('team search in workers', () => {
  it('proves the best team of parallel starts', async () => {
    const pool = threads(problem([2, 3]).prepare)
    const starts: TeamSearchStarts[] = []
    const events = await collect(pool, { onStarts: (s) => starts.push(s) })
    expect(events[0].kind).toBe('incumbent')
    expect(events.at(-1)).toMatchObject({
      kind: 'finished',
      reason: 'exhausted',
      state: { best: { assignment: { t: ['a0_3'] } }, frontier: [] },
    })
    expect(starts[0]).toEqual({ prepared: false, finished: 0, agreement: 0 })
    // every start is a different seed
    const seeds = pool.commands('start').map(({ seed }) => seed)
    expect(new Set(seeds).size).toBe(seeds.length)
  })

  it.each([1, 2, 7])('covers the whole space with %i threads', async (n) => {
    // bounds above every team: each of the 4096 must be decided on its own
    const { prepare, best } = problem([2], { slots: 4, items: 8, loose: 100 })
    const pool = threads(prepare)
    const events = await collect(pool, { threads: n })
    const { state, reason } = events.at(-1)!
    expect(reason).toBe('exhausted')
    expect(state.best?.evaluation.objective).toBe(best)
    expect(state.accounting).toEqual({
      total: '4096',
      checked: '4096',
      excluded: '0',
      remaining: '0',
    })
    expect(state.counts.verified).toBe(4096)
    expect(pool.count()).toBe(n)
    if (n > 1)
      expect(
        new Set(
          pool.log.flatMap(({ worker, data }) =>
            data.command === 'regions' ? [worker] : []
          )
        ).size
      ).toBeGreaterThan(1)
  })

  it('ends as soon as the fronts prove the best team', async () => {
    // regions alone would have to decide each of the 4096 teams
    const { prepare, best } = problem([2], {
      slots: 4,
      items: 8,
      loose: 100,
      fronts: function* ({ onTeam }) {
        yield undefined
        onTeam([[0, 1, 2, 3].map((slot) => `a${slot}_5`)])
        onTeam([[0, 1, 2, 3].map((slot) => `a${slot}_8`)])
        // no better than the record: must not be reported
        onTeam([[0, 1, 2, 3].map((slot) => `a${slot}_7`)])
      },
    })
    for (const n of [1, 4]) {
      const pool = threads(prepare)
      const events = await collect(pool, { threads: n })
      const { state, reason } = events.at(-1)!
      expect(reason).toBe('exhausted')
      expect(state.best?.evaluation.objective).toBe(best)
      expect(state.frontier).toEqual([])
      expect(state.accounting?.remaining).toBe('0')
      expect(pool.commands('fronts')).toHaveLength(1)
      expect(state.counts.verified).toBeLessThan(4096)
    }
  })

  it('proves with the fronts that there is no team', async () => {
    const { prepare } = problem([undefined], {
      fronts: function* () {
        yield undefined
      },
    })
    const events = await collect(threads(prepare), { threads: 1 })
    expect(events.at(-1)).toMatchObject({
      reason: 'exhausted',
      state: { best: undefined, frontier: [] },
    })
  })

  it('leaves what the fronts cannot decide to the regions', async () => {
    const { prepare, best } = problem([2], {
      slots: 4,
      items: 8,
      loose: 100,
      // biome-ignore lint/correctness/useYield: it fails at once
      fronts: function* () {
        throw new RangeError('Invalid array length')
      },
    })
    const events = await collect(threads(prepare))
    const { state, reason } = events.at(-1)!
    expect(reason).toBe('exhausted')
    expect(state.best?.evaluation.objective).toBe(best)
    expect(state.counts.verified).toBe(4096)
  })

  it('shares records and limits with the fronts', async () => {
    const started = performance.now()
    let reached = false
    const { prepare, best } = problem([2, 8], {
      slots: 4,
      items: 8,
      loose: 100,
      startMs: 300,
      fronts: function* ({ record }) {
        // goes on until another thread has found the best team
        while (!reached && performance.now() - started < 10_000) {
          reached = record() === 80
          yield 90
        }
        while (performance.now() - started < 4_000) yield 90
      },
    })
    const events = await collect(threads(prepare), {
      threads: 3,
      aloneMs: 1000,
    })
    expect(best).toBe(80)
    expect(reached).toBe(true)
    // the regions know only bounds above 100
    expect(
      events.some(
        ({ state }) => state.bounds?.length && Math.max(...state.bounds) === 90
      )
    ).toBe(true)
  })

  it('leaves the processor to the fronts', async () => {
    const started = performance.now()
    const { prepare } = problem([2], {
      slots: 4,
      items: 8,
      loose: 100,
      fronts: function* () {
        while (performance.now() - started < 1_000) yield 90
      },
    })
    const pool = threads(prepare)
    const events = await collect(pool)
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(pool.commands('regions')).toHaveLength(0)
  })

  it('closes regions instead of opening more at the frontier limit', async () => {
    const { prepare } = problem([2], { slots: 4, items: 8, loose: 100 })
    const pool = threads(prepare)
    const events = await collect(pool, { frontierLimit: 10 })
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(pool.commands('regions').some(({ closing }) => closing)).toBe(true)
  })

  it('computes the shared ranges once', async () => {
    const pool = threads(
      problem([2], { slots: 4, items: 8, loose: 100 }).prepare
    )
    await collect(pool)
    expect(pool.commands('envelope')).toHaveLength(1)
  })

  it('agrees on a record before searching regions with one thread', async () => {
    const pool = threads(problem([2, 3]).prepare)
    const events = await collect(pool, { threads: 1 })
    expect(events.at(-1)?.reason).toBe('exhausted')
    const order = pool.log.map(({ data }) => data.command)
    expect(order.indexOf('envelope')).toBeGreaterThan(
      order.lastIndexOf('start')
    )
  })

  it('leaves the processor to the starts until they agree', async () => {
    const pool = threads(problem([2], { startMs: 30 }).prepare)
    const before: number[] = []
    await collect(pool, {
      threads: 7,
      onStarts: ({ agreement }) => {
        if (agreement < 3) before.push(pool.commands('regions').length)
      },
    })
    expect(before.length).toBeGreaterThan(3)
    expect(Math.max(...before)).toBe(0)
    expect(pool.commands('regions').length).toBeGreaterThan(0)
  })

  it('goes on without a record when no start finds a team', async () => {
    const pool = threads(problem([undefined]).prepare)
    const events = await collect(pool)
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(events.at(-1)?.state.best?.assignment).toEqual({ t: ['a0_3'] })
  })

  it('resumes a stopped search without starting over', async () => {
    const { prepare, best } = problem([2], { slots: 4, items: 8, loose: 100 })
    const controller = new AbortController()
    const first = await collect(
      threads(prepare),
      { signal: controller.signal },
      ({ state }) => state.counts.regions && controller.abort()
    )
    const stopped = first.at(-1)!
    expect(stopped.reason).toBe('cancelled')
    expect(stopped.state.frontier.length).toBeGreaterThan(0)
    const pool = threads(prepare)
    const events = await collect(pool, { resume: stopped.state })
    const { reason, state } = events.at(-1)!
    expect(reason).toBe('exhausted')
    expect(state.counts.verified).toBe(4096)
    expect(state.best?.evaluation.objective).toBe(best)
    expect(
      pool.log.flatMap(({ data }) =>
        data.command === 'prepare' ? [] : [data.command]
      )[0]
    ).toBe('fronts')
    // the starts are behind it: it comes to them only beside the regions
    const order = pool.log.map(({ data }) => data.command)
    if (order.includes('start'))
      expect(order.indexOf('start')).toBeGreaterThan(order.indexOf('regions'))
  })

  it('refuses a saved search of another problem', async () => {
    const controller = new AbortController()
    const first = await collect(
      threads(problem([2]).prepare),
      { signal: controller.signal },
      () => controller.abort()
    )
    const pool = threads(problem([2], { items: 4 }).prepare)
    await expect(
      collect(pool, { resume: first.at(-1)!.state })
    ).rejects.toThrow('Search domains changed')
    expect(pool.alive.size).toBe(0)
  })

  it('keeps the record when stopped during the starts', async () => {
    const controller = new AbortController()
    const pool = threads(problem([2], { startMs: 20 }).prepare)
    const events = await collect(pool, {
      signal: controller.signal,
      onStarts: ({ best }) => best && controller.abort(),
    })
    expect(events.at(-1)?.reason).toBe('cancelled')
    expect(events.at(-1)?.state.best?.assignment).toEqual({ t: ['a0_2'] })
    expect(events.at(-1)?.state.frontier.length).toBeGreaterThan(0)
  })

  it('yields nothing when stopped before the first record', async () => {
    const controller = new AbortController()
    const events = await collect(threads(problem([2]).prepare), {
      signal: controller.signal,
      onStarts: () => controller.abort(),
    })
    expect(events).toEqual([])
  })

  it('reports a failed thread and stops the others', async () => {
    const pool = threads(() => {
      throw new Error('Broken problem')
    })
    await expect(collect(pool)).rejects.toThrow('Broken problem')
    expect(pool.alive.size).toBe(0)
  })
})
