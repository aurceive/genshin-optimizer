import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import {
  areArtifactSetDomainsPossible,
  supportedArtifactSetDomains,
} from '@genshin-optimizer/gi/solver'
import {
  createRegionSearchMetrics,
  type RegionSearchOptions,
  searchTeamRegions,
} from './teamRegionSearch'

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

  it('reports rectangular frontier volume separately from valid solution counts', async () => {
    const metrics = createRegionSearchMetrics()
    const events = await run({
      variables: [
        { member: 'a', slot: 0, candidates: ['x', 'y'] },
        { member: 'b', slot: 0, candidates: ['x', 'y'] },
      ],
      setsPossible: () => true,
      verify: () => ({ objective: 1, constraints: [], feasible: true }),
      propagateAllDifferent: true,
      metrics,
      maxRegions: 1,
      progressEvery: 1,
    })
    expect(metrics.totalCartesian).toBe('4')
    expect(metrics.frontierCartesian).toBe('4')
    expect(metrics.frontierRegions).toBe(2)
    expect(events.at(-1)?.state.counts.verified).toBe(0)
    expect(metrics.matchingMs).toBeGreaterThanOrEqual(0)
  })

  it('records the peak between events without changing the search', async () => {
    const options: RegionSearchOptions = {
      variables: ['a', 'b', 'c'].map((member) => ({
        member,
        slot: 0,
        candidates: [`${member}1`, `${member}2`],
      })),
      setsPossible: () => true,
      verify: () => ({ objective: 1, constraints: [], feasible: false }),
      maxRegions: 5,
      progressEvery: 100,
    }
    const metrics = createRegionSearchMetrics()
    const measured = await run({ ...options, metrics })
    const plain = await run(options)
    expect(measured).toEqual(plain)
    expect(metrics.maxFrontierRegions).toBe(4)
    expect(metrics.frontierRegions).toBe(2)
  })

  it('preserves member IDs that collide with object prototypes', async () => {
    let verified = 0
    const member = '__proto__'
    const events = await run({
      variables: [{ member, slot: 0, candidates: ['x'] }],
      setsPossible: () => true,
      verify: (assignment) => {
        expect(assignment[member]).toEqual(['x'])
        verified++
        return { objective: 1, constraints: [], feasible: true }
      },
      maxRegions: 1,
      progressEvery: 1,
    })
    expect(verified).toBe(1)
    expect(events.at(-1)?.state.best?.assignment[member]).toEqual(['x'])
  })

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

  it('splits set groups before individual items and resumes without omissions', async () => {
    const visited: string[] = []
    const options: RegionSearchOptions = {
      variables: [
        {
          member: 'a',
          slot: 0,
          candidates: ['a1', 'a2', 'b1', 'b2'],
          groups: ['A', 'A', 'B', 'B'],
        },
        { member: 'b', slot: 0, candidates: ['a1', 'b1'] },
      ],
      setsPossible: () => true,
      propagateAllDifferent: true,
      verify: (assignment) => {
        visited.push(`${assignment['a'][0]}:${assignment['b'][0]}`)
        return { objective: 1, constraints: [], feasible: false }
      },
      maxRegions: 1,
      progressEvery: 1,
    }
    let events = await run(options)
    expect(events.at(-1)?.state.frontier).toEqual([
      [
        [2, 4],
        [0, 2],
      ],
      [
        [0, 2],
        [0, 2],
      ],
    ])
    expect(events.at(-1)?.state.counts.groupSplits).toBe(1)
    while (events.at(-1)?.reason === 'budget')
      events = await run({ ...options, resume: events.at(-1)!.state })
    expect(visited.sort()).toEqual([
      'a1:b1',
      'a2:a1',
      'a2:b1',
      'b1:a1',
      'b2:a1',
      'b2:b1',
    ])
  })

  it('discards only choices rejected by sound propagation', async () => {
    const visited: string[] = []
    const events = await run({
      variables: [{ member: 'a', slot: 0, candidates: ['bad', 'good'] }],
      setsPossible: () => true,
      propagateSets: (domains) => [domains[0].filter((id) => id !== 'bad')],
      propagateAllDifferent: true,
      verify: (assignment) => {
        visited.push(assignment['a'][0])
        return { objective: 1, constraints: [], feasible: true }
      },
      maxRegions: 10,
      progressEvery: 10,
    })
    expect(visited).toEqual(['good'])
    expect(events.at(-1)?.state.counts.setPrunedItems).toBe(1)
    expect(events.at(-1)?.reason).toBe('exhausted')
  })

  it('covers the independent brute-force set and shared-item solutions', async () => {
    const setOf = (id: string): ArtifactSetKey =>
      id.startsWith('a') ? 'Adventurer' : 'Berserker'
    const variables = ['a', 'b'].flatMap((member) =>
      Array.from({ length: 5 }, (_, slot) => ({
        member,
        slot,
        candidates: [`a${slot}`, `b${slot}`],
        groups: ['Adventurer', 'Berserker'],
      }))
    )
    const exclusions = { Adventurer: [2] as (2 | 4)[] }
    const sets = (domains: readonly (readonly string[])[], offset: number) =>
      domains.slice(offset, offset + 5).map((ids) => new Set(ids.map(setOf)))
    const visited: string[] = []
    const events = await run({
      variables,
      setsPossible: (domains) =>
        [0, 5].every((offset) =>
          areArtifactSetDomainsPossible(sets(domains, offset), exclusions)
        ),
      propagateAllDifferent: true,
      propagateSets: (domains) => {
        const result = [...domains]
        for (const offset of [0, 5]) {
          const supported = supportedArtifactSetDomains(
            sets(domains, offset),
            exclusions
          )
          if (!supported) return undefined
          for (let slot = 0; slot < 5; slot++)
            result[offset + slot] = domains[offset + slot].filter((id) =>
              supported[slot].has(setOf(id))
            )
        }
        return result
      },
      verify: ({ a, b }) => {
        visited.push(`${a.join(',')}|${b.join(',')}`)
        return { objective: 1, constraints: [], feasible: true }
      },
      maxRegions: 10000,
      progressEvery: 10000,
    })
    const expected = Array.from({ length: 32 }, (_, mask) => mask)
      .filter((mask) => {
        const count = Array.from(
          { length: 5 },
          (_, i) => (mask >> i) & 1
        ).reduce((a, b) => a + b, 0)
        return [0, 1, 4, 5].includes(count)
      })
      .map((mask) => {
        const a = Array.from(
          { length: 5 },
          (_, i) => `${mask & (1 << i) ? 'a' : 'b'}${i}`
        )
        const b = Array.from(
          { length: 5 },
          (_, i) => `${mask & (1 << i) ? 'b' : 'a'}${i}`
        )
        return `${a.join(',')}|${b.join(',')}`
      })
    expect(visited.sort()).toEqual(expected.sort())
    expect(events.at(-1)?.reason).toBe('exhausted')
  })
})
