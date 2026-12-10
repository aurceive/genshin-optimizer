import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import { isArtifactSetCombinationAllowed } from '@genshin-optimizer/gi/solver'
import {
  inferRequiredFourPieceSet,
  requiredFourPieceFrontier,
  supportedRequiredFourPieceDomains,
} from './teamTargetSetInference'

it('infers a required four-piece set without excluding any legal combination', () => {
  const main: ArtifactSetKey = 'ViridescentVenerer'
  const other: ArtifactSetKey = 'GladiatorsFinale'
  const third: ArtifactSetKey = 'WanderersTroupe'
  const domains = Array.from({ length: 5 }, () => new Set([main, other, third]))
  const exclusion = {
    rainbow: [2, 4] as (2 | 4)[],
    ViridescentVenerer: [2] as (2 | 4)[],
    GladiatorsFinale: [2, 4] as (2 | 4)[],
    WanderersTroupe: [2, 4] as (2 | 4)[],
  }
  expect(inferRequiredFourPieceSet(domains, exclusion)).toBe(main)
  let valid = 0
  for (const a of domains[0])
    for (const b of domains[1])
      for (const c of domains[2])
        for (const d of domains[3])
          for (const e of domains[4]) {
            const sets = [a, b, c, d, e]
            if (!isArtifactSetCombinationAllowed(sets, exclusion)) continue
            valid++
            expect(
              sets.filter((set) => set === main).length
            ).toBeGreaterThanOrEqual(4)
          }
  expect(valid).toBeGreaterThan(0)
})

it('never infers an invalid requirement across small domains and exclusions', () => {
  const first: ArtifactSetKey = 'ViridescentVenerer'
  const second: ArtifactSetKey = 'GladiatorsFinale'
  const choices = [[first], [second], [first, second]]
  const exclusions: (2 | 4)[][] = [[], [2], [4], [2, 4]]
  let inferences = 0
  for (const rainbow of exclusions)
    for (const firstExclusion of exclusions)
      for (const secondExclusion of exclusions) {
        const exclusion = {
          rainbow,
          ViridescentVenerer: firstExclusion,
          GladiatorsFinale: secondExclusion,
        }
        for (let pattern = 0; pattern < 3 ** 5; pattern++) {
          let remaining = pattern
          const domains = Array.from({ length: 5 }, () => {
            const domain = new Set(choices[remaining % 3])
            remaining = Math.floor(remaining / 3)
            return domain
          })
          const required = inferRequiredFourPieceSet(domains, exclusion)
          if (!required) continue
          inferences++
          for (const a of domains[0])
            for (const b of domains[1])
              for (const c of domains[2])
                for (const d of domains[3])
                  for (const e of domains[4]) {
                    const assignment = [a, b, c, d, e]
                    if (!isArtifactSetCombinationAllowed(assignment, exclusion))
                      continue
                    expect(
                      assignment.filter((set) => set === required).length
                    ).toBeGreaterThanOrEqual(4)
                  }
        }
      }
  expect(inferences).toBeGreaterThan(0)
})

it('omits empty four-piece cases and rejects noncontiguous required sets', () => {
  const main: ArtifactSetKey = 'ViridescentVenerer'
  const other: ArtifactSetKey = 'GladiatorsFinale'
  const variables = Array.from({ length: 5 }, (_, slot) => ({
    member: 'a',
    slot,
    candidates: slot === 0 ? ['off'] : ['main', 'off'],
    groups: slot === 0 ? [other] : [main, other],
  }))
  const requirements = new Map([['a', main]])
  expect(requiredFourPieceFrontier(variables, requirements)).toEqual([
    [
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
      [0, 1],
    ],
  ])
  expect(
    requiredFourPieceFrontier(
      variables.map((variable, i) =>
        i === 1
          ? { ...variable, candidates: ['off'], groups: [other] }
          : variable
      ),
      requirements
    )
  ).toEqual([])
  expect(() =>
    requiredFourPieceFrontier(
      variables.map((variable, i) =>
        i === 1 ? { ...variable, groups: [other, main] } : variable
      ),
      requirements
    )
  ).toThrow('must precede')
})

it('makes no inference when more than one set can repeat or rainbow is allowed', () => {
  const domains = Array.from(
    { length: 5 },
    () => new Set<ArtifactSetKey>(['ViridescentVenerer', 'GladiatorsFinale'])
  )
  expect(
    inferRequiredFourPieceSet(domains, { rainbow: [2, 4] })
  ).toBeUndefined()
  expect(
    inferRequiredFourPieceSet(domains, {
      GladiatorsFinale: [2, 4],
      ViridescentVenerer: [2],
    })
  ).toBeUndefined()
})

it('preserves exactly the choices supported by a four-piece requirement', () => {
  const main: ArtifactSetKey = 'ViridescentVenerer'
  const other: ArtifactSetKey = 'GladiatorsFinale'
  const choices = [[main], [other], [main, other]]
  for (let pattern = 0; pattern < 3 ** 5; pattern++) {
    let remaining = pattern
    const domains = Array.from({ length: 5 }, () => {
      const domain = new Set(choices[remaining % 3])
      remaining = Math.floor(remaining / 3)
      return domain
    })
    const expected = domains.map(() => new Set<ArtifactSetKey>())
    let valid = 0
    for (const a of domains[0])
      for (const b of domains[1])
        for (const c of domains[2])
          for (const d of domains[3])
            for (const e of domains[4]) {
              const assignment = [a, b, c, d, e]
              if (assignment.filter((set) => set === main).length < 4) continue
              valid++
              assignment.forEach((set, i) => expected[i].add(set))
            }
    const actual = supportedRequiredFourPieceDomains(domains, main)
    if (!valid) expect(actual).toBeUndefined()
    else expect(actual).toEqual(expected)
  }
})
