import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import {
  areArtifactSetDomainsPossible,
  isArtifactSetCombinationAllowed,
  supportedArtifactSetDomains,
} from '@genshin-optimizer/gi/solver'
import {
  createRegionSearchMetrics,
  type RegionSearchOptions,
  searchTeamRegions,
} from './teamRegionSearch'
import { countStructuralRegionPoints } from './teamStructuralCount'
import {
  requiredFourPieceFrontier,
  supportedRequiredFourPieceDomains,
} from './teamTargetSetInference'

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

  it('covers four-piece regions exactly across saved frontiers and shared IDs', async () => {
    const main: ArtifactSetKey = 'ViridescentVenerer'
    const off: ArtifactSetKey = 'GladiatorsFinale'
    const exclusion = {
      rainbow: [2, 4] as (2 | 4)[],
      ViridescentVenerer: [2] as (2 | 4)[],
      GladiatorsFinale: [2, 4] as (2 | 4)[],
    }
    const setFor = (id: string) => (id.endsWith('-main') ? main : off)
    const grouped = ['a', 'b'].flatMap((member) =>
      Array.from({ length: 5 }, (_, slot) => ({
        member,
        slot,
        candidates: [`${member}-${slot}-main`, `${slot}-off`],
        groups: [main, off],
      }))
    )
    const setDomains = (
      domains: readonly (readonly string[])[],
      offset: number
    ) =>
      domains
        .slice(offset, offset + 5)
        .map((domain) => new Set(domain.map(setFor)))
    const initialFrontier = requiredFourPieceFrontier(
      grouped,
      new Map([
        ['a', main],
        ['b', main],
      ])
    )
    expect(initialFrontier).toHaveLength(36)
    for (let point = 0; point < 2 ** grouped.length; point++) {
      const coordinates = grouped.map((_, i) => (point >> i) & 1)
      const covered = initialFrontier.filter((region) =>
        region.every(
          ([start, end], i) => coordinates[i] >= start && coordinates[i] < end
        )
      ).length
      const validSets = [0, 5].every(
        (offset) =>
          coordinates.slice(offset, offset + 5).filter((value) => value === 0)
            .length >= 4
      )
      expect(covered).toBe(validSets ? 1 : 0)
    }
    const visited: string[] = []
    const options: RegionSearchOptions = {
      variables: grouped,
      setsPossible: (domains) =>
        [0, 5].every((offset) =>
          areArtifactSetDomainsPossible(setDomains(domains, offset), exclusion)
        ),
      propagateSets: (domains) => {
        const result = [...domains]
        for (const offset of [0, 5]) {
          const required = supportedRequiredFourPieceDomains(
            setDomains(domains, offset),
            main
          )
          if (!required) return undefined
          const supported = supportedArtifactSetDomains(required, exclusion)
          if (!supported) return undefined
          for (let i = 0; i < 5; i++)
            result[offset + i] = domains[offset + i].filter((id) =>
              supported[i].has(setFor(id))
            )
        }
        return result
      },
      propagateAllDifferent: true,
      trackCartesian: true,
      initialFrontier,
      maxRegions: 30,
      progressEvery: 30,
      verify: (assignment) => {
        const ids = [...assignment['a'], ...assignment['b']]
        return {
          objective: ids.filter((id) => setFor(id) === off).length,
          constraints: [],
          feasible: true,
        }
      },
      onVerified: (assignment) => {
        visited.push(JSON.stringify([...assignment['a'], ...assignment['b']]))
      },
    }
    const expected: string[] = []
    for (let point = 0; point < 2 ** grouped.length; point++) {
      const ids = grouped.map(
        ({ candidates }, i) => candidates[(point >> i) & 1]
      )
      if (new Set(ids).size !== ids.length) continue
      if (
        ![0, 5].every((offset) =>
          isArtifactSetCombinationAllowed(
            ids.slice(offset, offset + 5).map(setFor),
            exclusion
          )
        )
      )
        continue
      expected.push(JSON.stringify(ids))
    }
    let events = await run(options)
    expect(events.at(-1)?.reason).toBe('budget')
    while (events.at(-1)?.reason === 'budget')
      events = await run({ ...options, resume: events.at(-1)!.state })
    expect(visited.sort()).toEqual(expected.sort())
    expect(expected).toHaveLength(31)
    expect(countStructuralRegionPoints(grouped, initialFrontier)).toBe(
      BigInt(31)
    )
    expect(events.at(-1)?.state.best?.evaluation.objective).toBe(2)
    expect(events.at(-1)?.state.accounting).toEqual({
      total: '1024',
      checked: '31',
      excluded: '993',
      remaining: '0',
    })
  })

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

  it('rejects overlapping initial regions or disabled accounting', async () => {
    const options: RegionSearchOptions = {
      variables: [{ member: 'a', slot: 0, candidates: ['x', 'y'] }],
      setsPossible: () => true,
      verify: () => ({ objective: 1, constraints: [], feasible: true }),
      maxRegions: 1,
      progressEvery: 1,
      initialFrontier: [[[0, 2]], [[1, 2]]],
      trackCartesian: true,
    }
    await expect(run(options)).rejects.toThrow('Overlapping initial')
    await expect(
      run({
        ...options,
        initialFrontier: [[[0, 1]]],
        trackCartesian: false,
      })
    ).rejects.toThrow('requires Cartesian accounting')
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

  it('reports newly verified candidates without allowing observers to alter the result', async () => {
    let observed = 0
    const events = await run({
      variables: [{ member: 'a', slot: 0, candidates: ['x'] }],
      setsPossible: () => true,
      verify: () => ({ objective: 4, constraints: [2], feasible: true }),
      onVerified: (assignment, evaluation) => {
        observed++
        assignment['a'][0] = 'changed'
        evaluation.constraints[0] = 0
      },
      maxRegions: 1,
      progressEvery: 1,
    })
    expect(observed).toBe(1)
    expect(events.at(-1)?.state.best).toEqual({
      assignment: { a: ['x'] },
      evaluation: { objective: 4, constraints: [2], feasible: true },
    })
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

  it('starts from a verified seed and ignores infeasible or worse ones', async () => {
    const verify = (assignment: Record<string, string[]>) => {
      const ids = ['a', 'b', 'c'].map((member) => assignment[member][0])
      return {
        objective: ids[0] === 'z' ? 2 : 1,
        constraints: [],
        feasible: ids[0] !== 'x',
      }
    }
    const events = await run({
      variables,
      setsPossible: () => true,
      verify,
      seeds: [
        { a: ['x'], b: ['y'], c: ['z'] }, // infeasible
        { a: ['z'], b: ['x'], c: ['y'] },
        { a: ['y'], b: ['x'], c: ['z'] }, // worse
      ],
      maxRegions: 100,
      progressEvery: 100,
    })
    const incumbents = events.filter((e) => e.kind === 'incumbent')
    // the seed is the first incumbent; the search finds nothing better
    expect(incumbents.map((e) => e.state.best?.evaluation.objective)).toEqual([
      2,
    ])
    expect(incumbents[0].state.counts.regions).toBe(0)
    expect(events.at(-1)?.state.best?.assignment).toEqual({
      a: ['z'],
      b: ['x'],
      c: ['y'],
    })
    // seeds do not count as covered points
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
        visited.add(assignment['a'][0])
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

  it('explores a context-selected middle branch without losing either side', async () => {
    const visited: string[] = []
    const options: RegionSearchOptions = {
      variables: [
        { member: 'a', slot: 0, candidates: ['a', 'b', 'c'] },
        { member: 'b', slot: 0, candidates: ['a', 'b', 'c'] },
      ],
      setsPossible: () => true,
      propagateAllDifferent: true,
      selectCandidate: (domains, variable) =>
        domains[variable].includes('b') ? 'b' : domains[variable][0],
      verify: ({ a, b }) => {
        visited.push(`${a[0]}${b[0]}`)
        return { objective: 1, constraints: [], feasible: false }
      },
      maxRegions: 1,
      progressEvery: 1,
    }
    let events = await run(options)
    while (events.at(-1)?.reason === 'budget')
      events = await run({ ...options, resume: events.at(-1)!.state })
    expect(visited.sort()).toEqual(['ab', 'ac', 'ba', 'bc', 'ca', 'cb'])
  })

  it('rejects a branch selector that returns a candidate outside the domain', async () => {
    await expect(
      run({
        variables,
        setsPossible: () => true,
        selectCandidate: () => 'missing',
        verify: () => ({ objective: 1, constraints: [], feasible: true }),
        maxRegions: 1,
        progressEvery: 1,
      })
    ).rejects.toThrow('Branch selector returned an invalid candidate')
  })

  it('preserves disjoint groups when the selected item is inside a group', async () => {
    const visited: string[] = []
    const events = await run({
      variables: [
        {
          member: 'a',
          slot: 0,
          candidates: ['a1', 'a2', 'b1', 'b2'],
          groups: ['A', 'A', 'B', 'B'],
        },
      ],
      setsPossible: () => true,
      trackCartesian: true,
      selectCandidate: (domains) =>
        domains[0].includes('b2') ? 'b2' : domains[0][0],
      verify: ({ a }) => {
        visited.push(a[0])
        return { objective: 1, constraints: [], feasible: false }
      },
      maxRegions: 100,
      progressEvery: 100,
    })
    expect(visited.sort()).toEqual(['a1', 'a2', 'b1', 'b2'])
    expect(events.at(-1)?.state.accounting).toEqual({
      total: '4',
      checked: '4',
      excluded: '0',
      remaining: '0',
    })
  })

  it('accounts for disjoint Cartesian points across rejection and resume', async () => {
    const options: RegionSearchOptions = {
      variables: [
        { member: 'a', slot: 0, candidates: ['x', 'y'] },
        { member: 'b', slot: 0, candidates: ['x', 'y'] },
      ],
      setsPossible: () => true,
      propagateAllDifferent: true,
      trackCartesian: true,
      selectCandidate: (domains, i) => domains[i][domains[i].length - 1],
      verify: () => ({ objective: 1, constraints: [], feasible: false }),
      maxRegions: 1,
      progressEvery: 1,
    }
    let events = await run(options)
    while (true) {
      const event = events.at(-1)!
      const accounting = event.state.accounting!
      expect(
        BigInt(accounting.checked) +
          BigInt(accounting.excluded) +
          BigInt(accounting.remaining)
      ).toBe(BigInt(accounting.total))
      expect(accounting.total).toBe('4')
      if (event.reason !== 'budget') break
      events = await run({ ...options, resume: event.state })
    }
    expect(events.at(-1)?.state.accounting).toEqual({
      total: '4',
      checked: '2',
      excluded: '2',
      remaining: '0',
    })
  })

  it('refuses inconsistent restored accounting rather than inventing history', async () => {
    const options: RegionSearchOptions = {
      variables: [{ member: 'a', slot: 0, candidates: ['x', 'y'] }],
      setsPossible: () => true,
      trackCartesian: true,
      selectCandidate: (domains, i) => domains[i][0],
      verify: () => ({ objective: 1, constraints: [], feasible: false }),
      maxRegions: 1,
      progressEvery: 1,
    }
    const state = (await run(options)).at(-1)!.state
    state.accounting!.remaining = '0'
    await expect(run({ ...options, resume: state })).rejects.toThrow(
      'Invalid Cartesian accounting'
    )
  })

  it('rejects overlapping restored regions even when their volumes add up', async () => {
    const options: RegionSearchOptions = {
      variables: [{ member: 'a', slot: 0, candidates: ['x', 'y'] }],
      setsPossible: () => true,
      trackCartesian: true,
      verify: () => ({ objective: 1, constraints: [], feasible: false }),
      maxRegions: 1,
      progressEvery: 1,
    }
    const state = (await run(options)).at(-1)!.state
    state.frontier[1] = state.frontier[0].map(([start, end]) => [start, end])
    await expect(run({ ...options, resume: state })).rejects.toThrow(
      'Overlapping Cartesian frontier'
    )
  })

  it('accounts for an empty Cartesian domain', async () => {
    const events = await run({
      variables: [{ member: 'a', slot: 0, candidates: [] }],
      setsPossible: () => true,
      trackCartesian: true,
      verify: () => {
        throw new Error('Empty space must not be verified')
      },
      maxRegions: 1,
      progressEvery: 1,
    })
    expect(events.at(-1)?.reason).toBe('exhausted')
    expect(events.at(-1)?.state.accounting).toEqual({
      total: '0',
      checked: '0',
      excluded: '0',
      remaining: '0',
    })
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
