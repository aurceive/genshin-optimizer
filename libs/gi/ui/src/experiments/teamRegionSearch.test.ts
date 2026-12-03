import { type RegionSearchOptions, searchTeamRegions } from './teamRegionSearch'

async function run(options: RegionSearchOptions) {
  const events = []
  for await (const event of searchTeamRegions(options)) events.push(event)
  return events
}

describe('constructive region search', () => {
  const variables = [
    { member: 'a', slot: 0, candidates: ['x', 'y', 'z'] },
    { member: 'b', slot: 0, candidates: ['x', 'y'] },
    { member: 'c', slot: 0, candidates: ['y', 'z'] },
  ]

  it('covers exactly the distinct assignments and publishes only feasible improvements', async () => {
    const visited: string[] = []
    const events = await run({
      variables,
      setsPossible: () => true,
      verify: (assignment) => {
        const ids = ['a', 'b', 'c'].map((member) => assignment[member][0])
        visited.push(ids.join(''))
        return {
          objective: ids[0] === 'z' ? 2 : 1,
          constraints: [],
          feasible: ids[0] !== 'x',
        }
      },
      maxRegions: 100,
      progressEvery: 100,
    })
    expect(visited.sort()).toEqual(['xyz', 'yxz', 'zxy'])
    expect(
      events
        .filter((e) => e.kind === 'incumbent')
        .map((e) => e.state.best?.evaluation.objective)
    ).toEqual([1, 2])
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(events.at(-1)?.state.counts.verified).toBe(3)
  })

  it('detects an impossible matching even when every domain is nonempty', async () => {
    const events = await run({
      variables: variables.map((v) => ({ ...v, candidates: ['x', 'y'] })),
      setsPossible: () => true,
      verify: () => {
        throw new Error('must not evaluate')
      },
      maxRegions: 1,
      progressEvery: 1,
    })
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(events.at(-1)?.state.counts.incompatible).toBe(1)
  })

  it('resumes the exact frontier even before finding a solution', async () => {
    const visited: string[] = []
    const options: RegionSearchOptions = {
      variables,
      setsPossible: () => true,
      verify: (assignment) => {
        visited.push(['a', 'b', 'c'].map((m) => assignment[m][0]).join(''))
        return { objective: 1, constraints: [], feasible: false }
      },
      maxRegions: 1,
      progressEvery: 10,
    }
    let events = await run(options)
    expect(events.at(-1)?.state.best).toBeUndefined()
    while (events.at(-1)?.reason === 'budget')
      events = await run({ ...options, resume: events.at(-1)!.state })
    expect(visited.sort()).toEqual(['xyz', 'yxz', 'zxy'])
    expect(events.at(-1)?.reason).toBe('exhausted')
    await expect(
      run({
        ...options,
        variables: [...variables].reverse(),
        resume: events.at(-1)!.state,
      })
    ).rejects.toThrow('Search domains changed')
  })

  it('can cancel without examining a region', async () => {
    const controller = new AbortController()
    controller.abort()
    const events = await run({
      variables,
      setsPossible: () => true,
      verify: () => {
        throw new Error('must not evaluate')
      },
      maxRegions: 100,
      progressEvery: 1,
      signal: controller.signal,
    })
    expect(events.at(-1)?.reason).toBe('cancelled')
    expect(events.at(-1)?.state.counts.regions).toBe(0)
    expect(events.at(-1)?.state.frontier).toHaveLength(1)
  })

  it('refuses to resume under changed constraints and rejects invalid verification', async () => {
    const options: RegionSearchOptions = {
      variables: [{ member: 'a', slot: 0, candidates: ['x'] }],
      context: 'constraints-v1',
      setsPossible: () => true,
      verify: () => ({ objective: 1, constraints: [], feasible: false }),
      maxRegions: 1,
      progressEvery: 1,
    }
    const events = await run(options)
    await expect(
      run({
        ...options,
        context: 'constraints-v2',
        resume: events.at(-1)!.state,
      })
    ).rejects.toThrow('Search domains changed')
    await expect(
      run({
        ...options,
        verify: () => ({
          objective: Number.NaN,
          constraints: [],
          feasible: true,
        }),
      })
    ).rejects.toThrow('non-finite')
  })

  it('occasionally explores older regions rather than staying in one prefix', async () => {
    const visited = new Set<string>()
    await run({
      variables: [
        { member: 'a', slot: 0, candidates: ['x', 'y'], priority: 1 },
        {
          member: 'b',
          slot: 0,
          candidates: Array.from({ length: 300 }, (_, i) => `item${i}`),
        },
      ],
      setsPossible: () => true,
      verify: (assignment) => {
        visited.add(assignment.a[0])
        return { objective: 1, constraints: [], feasible: true }
      },
      maxRegions: 300,
      progressEvery: 300,
    })
    expect(visited).toEqual(new Set(['x', 'y']))
  })
})
