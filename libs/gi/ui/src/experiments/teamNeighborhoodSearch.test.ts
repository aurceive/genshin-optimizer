import type {
  NeighborhoodSearchOptions,
  SearchAssignment,
  SearchEvent,
} from './teamNeighborhoodSearch'
import { searchTeamNeighborhood } from './teamNeighborhoodSearch'

async function collect(options: NeighborhoodSearchOptions) {
  const events: SearchEvent[] = []
  for await (const event of searchTeamNeighborhood(options)) events.push(event)
  return events
}

function options(): NeighborhoodSearchOptions {
  const values: Record<string, number> = { a: 1, b: 2, c: 4, d: 8 }
  const evaluate = (assignment: SearchAssignment) => {
    const [a, b] = [values[assignment.one[0]], values[assignment.two[0]]]
    return { objective: a * 2 + b, constraints: [b], feasible: b >= 1 }
  }
  return {
    initial: { one: ['a'], two: ['b'] },
    domains: { one: [['a', 'b', 'c']], two: [['a', 'b', 'd']] },
    check: (assignment) => {
      if (new Set(Object.values(assignment).flat()).size !== 2)
        return ['duplicate']
      if (!['a', 'b', 'c'].includes(assignment.one[0])) return ['domain']
      if (!['a', 'b', 'd'].includes(assignment.two[0])) return ['domain']
      return []
    },
    estimate: (assignment) => evaluate(assignment).objective,
    verify: evaluate,
    maxCandidates: 100,
    progressEvery: 2,
  }
}

it('emits only verified feasible improvements and reports progress', async () => {
  const events = await collect(options())
  const incumbents = events.filter((event) => event.kind === 'incumbent')
  expect(incumbents[0].evaluation.objective).toBe(4)
  expect(incumbents.at(-1)?.evaluation.objective).toBe(16)
  expect(events.some((event) => event.kind === 'progress')).toBe(true)
  expect(events.at(-1)?.reason).toBe('neighborhood-exhausted')
})

it('rejects infeasible estimates and returns the verified incumbent at budget', async () => {
  const config = options()
  config.maxCandidates = 2
  config.verify = (assignment) => ({
    objective: assignment.one[0] === 'c' ? 100 : 4,
    constraints: [0],
    feasible: assignment.one[0] !== 'c',
  })
  const events = await collect(config)
  expect(events.at(-1)?.evaluation.objective).toBe(4)
  expect(events.at(-1)?.reason).toBe('budget')
  expect(events.at(-1)?.counts.infeasible).toBeGreaterThan(0)
})

it('supports cross-member swaps and does not claim proof', async () => {
  const config = options()
  config.domains = { one: [['a', 'b']], two: [['a', 'b']] }
  const events = await collect(config)
  expect(events.at(-1)?.evaluation.objective).toBe(5)
  expect(events.at(-1)?.assignment).toEqual({ one: ['b'], two: ['a'] })
})

it('can transfer a used artifact while replacing it with a free artifact', async () => {
  const config: NeighborhoodSearchOptions = {
    initial: { one: ['a'], two: ['b'] },
    domains: { one: [['a', 'b']], two: [['b', 'd']] },
    check: ({ one, two }) =>
      ['a', 'b'].includes(one[0]) &&
      ['b', 'd'].includes(two[0]) &&
      one[0] !== two[0]
        ? []
        : ['invalid'],
    estimate: ({ one }) => (one[0] === 'b' ? 10 : 1),
    verify: ({ one }) => ({
      objective: one[0] === 'b' ? 10 : 1,
      constraints: [],
      feasible: true,
    }),
    maxCandidates: 100,
    progressEvery: 100,
  }
  expect((await collect(config)).at(-1)?.evaluation.objective).toBe(1)
  const result = await collect({ ...config, includePairs: true })
  expect(result.at(-1)?.assignment).toEqual({ one: ['b'], two: ['d'] })
  expect(result.at(-1)?.evaluation.objective).toBe(10)
})

it('can traverse a valid two-slot change when single changes are invalid', async () => {
  const config: NeighborhoodSearchOptions = {
    initial: { one: ['a', 'b'] },
    domains: {
      one: [
        ['a', 'c'],
        ['b', 'd'],
      ],
    },
    check: ({ one }) =>
      (one[0] === 'a' && one[1] === 'b') || (one[0] === 'c' && one[1] === 'd')
        ? []
        : ['set'],
    estimate: ({ one }) => (one[0] === 'c' ? 10 : 1),
    verify: ({ one }) => ({
      objective: one[0] === 'c' ? 10 : 1,
      constraints: [],
      feasible: true,
    }),
    maxCandidates: 100,
    progressEvery: 10,
  }
  expect((await collect(config)).at(-1)?.evaluation.objective).toBe(1)
  expect(
    (await collect({ ...config, includePairs: true })).at(-1)?.evaluation
      .objective
  ).toBe(10)
})

it('shares a limited pair budget between different slot pairs', async () => {
  const estimated: string[] = []
  await collect({
    initial: { one: ['a', 'b', 'c'] },
    domains: {
      one: [
        ['a', 'd', 'e'],
        ['b', 'f', 'g'],
        ['c', 'h', 'i'],
      ],
    },
    check: () => [],
    estimate: ({ one }) => {
      estimated.push(one.join(''))
      return 1
    },
    verify: () => ({ objective: 1, constraints: [], feasible: true }),
    includePairs: true,
    maxCandidates: 9,
    progressEvery: 100,
  })
  expect(estimated.slice(-3)).toEqual(['dfc', 'dbh', 'afh'])
})

it('repairs an infeasible improvement using another member', async () => {
  const config: NeighborhoodSearchOptions = {
    initial: { one: ['a'], two: ['b'] },
    domains: { one: [['a', 'c']], two: [['b', 'd']] },
    check: () => [],
    estimate: ({ one }) => (one[0] === 'c' ? 10 : 1),
    verify: ({ one, two }) => ({
      objective: one[0] === 'c' ? 10 : 1,
      constraints: [two[0] === 'd' ? 1 : 0],
      feasible: one[0] !== 'c' || two[0] === 'd',
    }),
    maxCandidates: 100,
    progressEvery: 10,
  }
  expect((await collect(config)).at(-1)?.evaluation.objective).toBe(1)
  const result = await collect({ ...config, repairMembers: ['two'] })
  expect(result.at(-1)?.assignment).toEqual({ one: ['c'], two: ['d'] })
  expect(result.at(-1)?.evaluation.objective).toBe(10)
})

it('filters repairs heuristically and still verifies promising repairs', async () => {
  const verified: string[] = []
  const config: NeighborhoodSearchOptions = {
    initial: { one: ['a'], two: ['b'] },
    domains: { one: [['a', 'c']], two: [['b', 'd', 'e']] },
    check: () => [],
    estimate: ({ one }) => (one[0] === 'c' ? 10 : 1),
    verify: ({ one, two }) => {
      verified.push(`${one[0]}${two[0]}`)
      return {
        objective: one[0] === 'c' ? 10 : 1,
        constraints: [],
        feasible: one[0] !== 'c' || two[0] === 'e',
      }
    },
    repairMembers: ['two'],
    isPromisingRepair: ({ two }) => two[0] === 'd',
    maxCandidates: 100,
    progressEvery: 100,
  }
  const events = await collect(config)
  expect(verified).toContain('cd')
  expect(verified).not.toContain('ce')
  expect(events.at(-1)?.assignment).toEqual(config.initial)
  expect(events.filter((event) => event.kind === 'incumbent')).toHaveLength(1)
})

it('continues exploring other neighbors while repairing an infeasible one', async () => {
  const verified: string[] = []
  await collect({
    initial: { one: ['a'], two: ['b'] },
    domains: { one: [['a', 'c', 'f', 'g', 'h']], two: [['b', 'd', 'e']] },
    check: () => [],
    estimate: ({ one }) => (one[0] === 'a' ? 1 : 10),
    verify: ({ one, two }) => {
      verified.push(`${one[0]}${two[0]}`)
      return {
        objective: one[0] === 'a' ? 1 : 10,
        constraints: [],
        feasible: one[0] === 'a',
      }
    },
    repairMembers: ['two'],
    maxCandidates: 8,
    progressEvery: 100,
  })
  expect(verified).toEqual([
    'ab',
    'cb',
    'cd',
    'fb',
    'fd',
    'gb',
    'gd',
    'hb',
    'hd',
  ])
})

it('rejects invalid starts and honors cancellation', async () => {
  const config = options()
  config.initial.two[0] = 'a'
  await expect(collect(config)).rejects.toThrow('Invalid initial assignment')
  const controller = new AbortController()
  controller.abort()
  const cancelled = await collect({ ...options(), signal: controller.signal })
  expect(cancelled.at(-1)?.reason).toBe('cancelled')
  expect(cancelled.at(-1)?.counts.generated).toBe(0)
})

it('yields to the event loop so cancellation can be processed', async () => {
  const controller = new AbortController()
  const search = searchTeamNeighborhood({
    ...options(),
    signal: controller.signal,
  })
  expect((await search.next()).value?.kind).toBe('incumbent')
  setTimeout(() => controller.abort(), 0)
  expect((await search.next()).value?.reason).toBe('cancelled')
})
