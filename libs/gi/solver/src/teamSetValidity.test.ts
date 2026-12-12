import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import {
  areArtifactSetDomainsPossible,
  isArtifactSetCombinationAllowed,
  supportedArtifactSetDomains,
} from './teamSetValidity.js'

const set = (...keys: ArtifactSetKey[]) => keys

describe('isArtifactSetCombinationAllowed', () => {
  test('applies the excluded 2-piece count', () => {
    expect(
      isArtifactSetCombinationAllowed(
        set('Adventurer', 'Adventurer', 'Berserker', 'Berserker', 'Instructor'),
        { Adventurer: [2] }
      )
    ).toBe(false)

    expect(
      isArtifactSetCombinationAllowed(
        set('Adventurer', 'Adventurer', 'Berserker', 'Berserker', 'Instructor'),
        { Instructor: [2] }
      )
    ).toBe(true)
  })

  describe('areArtifactSetDomainsPossible', () => {
    test('never rejects a domain with an allowed completion', () => {
      const choices: ArtifactSetKey[][] = [
        ['Adventurer'],
        ['Berserker'],
        ['Instructor'],
        ['Adventurer', 'Berserker'],
        ['Berserker', 'Instructor'],
      ]
      const exclusions: ArtSetExclusion[] = [
        {},
        { Adventurer: [2] },
        { Adventurer: [2, 4], rainbow: [2, 4] },
        { Berserker: [4], rainbow: [2] },
      ]
      for (const exclusion of exclusions)
        for (let code = 0; code < choices.length ** 5; code++) {
          let digits = code
          const domains = Array.from({ length: 5 }, () => {
            const domain = choices[digits % choices.length]
            digits = Math.floor(digits / choices.length)
            return domain
          })

          let completions: ArtifactSetKey[][] = [[]]
          for (const domain of domains)
            completions = completions.flatMap((prefix) =>
              domain.map((value) => [...prefix, value])
            )
          if (
            completions.some((completion) =>
              isArtifactSetCombinationAllowed(completion, exclusion)
            )
          )
            expect(
              areArtifactSetDomainsPossible(
                domains.map((domain) => new Set(domain)),
                exclusion
              )
            ).toBe(true)
        }
    })

    test('rejects impossible counts and fully determined invalid rainbow', () => {
      expect(
        areArtifactSetDomainsPossible(
          [
            set('Adventurer'),
            set('Adventurer'),
            set('Berserker'),
            set('Instructor'),
            set('Scholar'),
          ].map((domain) => new Set(domain)),
          { Adventurer: [2, 4] }
        )
      ).toBe(false)
      expect(
        areArtifactSetDomainsPossible(
          [
            set('Adventurer'),
            set('Adventurer'),
            set('Berserker'),
            set('Instructor'),
            set('Scholar'),
          ].map((domain) => new Set(domain)),
          { rainbow: [2] }
        )
      ).toBe(false)
    })
  })

  test('applies the excluded 4-piece count', () => {
    expect(
      isArtifactSetCombinationAllowed(
        set(
          'Adventurer',
          'Adventurer',
          'Adventurer',
          'Adventurer',
          'Berserker'
        ),
        { Adventurer: [4] }
      )
    ).toBe(false)

    expect(
      isArtifactSetCombinationAllowed(
        set('Adventurer', 'Adventurer', 'Berserker', 'Berserker', 'Instructor'),
        { Adventurer: [4] }
      )
    ).toBe(true)
  })

  test('applies rainbow exclusions to the number of singleton sets', () => {
    const threeRainbows = set(
      'Adventurer',
      'Adventurer',
      'Berserker',
      'Instructor',
      'Scholar'
    )
    expect(
      isArtifactSetCombinationAllowed(threeRainbows, { rainbow: [2] })
    ).toBe(false)
    expect(
      isArtifactSetCombinationAllowed(threeRainbows, { rainbow: [4] })
    ).toBe(true)
  })

  test('handles five pieces and preserves common exclusion semantics', () => {
    const fivePieceSet = set(
      'Adventurer',
      'Adventurer',
      'Adventurer',
      'Adventurer',
      'Adventurer'
    )
    expect(
      isArtifactSetCombinationAllowed(fivePieceSet, { Adventurer: [2] })
    ).toBe(true)
    expect(
      isArtifactSetCombinationAllowed(fivePieceSet, { Adventurer: [4] })
    ).toBe(false)

    expect(
      isArtifactSetCombinationAllowed(
        set('Adventurer', 'Adventurer', 'Adventurer', 'Adventurer'),
        {}
      )
    ).toBe(false)
    expect(
      isArtifactSetCombinationAllowed(
        set(
          'Adventurer',
          'Adventurer',
          'Adventurer',
          'Adventurer',
          'Adventurer',
          'Berserker'
        ),
        {}
      )
    ).toBe(false)
  })

  test('allows missing and unrelated exclusion configurations', () => {
    const combination = set(
      'Adventurer',
      'Adventurer',
      'Berserker',
      'Berserker',
      'Instructor'
    )
    expect(isArtifactSetCombinationAllowed(combination)).toBe(true)
    expect(isArtifactSetCombinationAllowed(combination, {})).toBe(true)
    expect(
      isArtifactSetCombinationAllowed(combination, {
        Scholar: [4],
      } satisfies ArtSetExclusion)
    ).toBe(true)
  })
})

describe('supportedArtifactSetDomains', () => {
  test('removes choices that cannot complete an allowed set', () => {
    const domains = [
      set('Adventurer'),
      set('Adventurer'),
      set('Adventurer'),
      set('Adventurer', 'Berserker'),
      set('Adventurer', 'Berserker'),
    ].map((domain) => new Set(domain))
    const result = supportedArtifactSetDomains(domains, { Adventurer: [4] })
    expect(result?.[3]).toEqual(new Set(['Berserker']))
    expect(result?.[4]).toEqual(new Set(['Berserker']))
  })

  test('never removes a choice used in an allowed completion', () => {
    const choices: ArtifactSetKey[][] = [
      ['Adventurer'],
      ['Berserker'],
      ['Instructor'],
      ['Adventurer', 'Berserker'],
      ['Berserker', 'Instructor'],
    ]
    const exclusions: ArtSetExclusion[] = [
      {},
      { Adventurer: [2] },
      { Adventurer: [2, 4], rainbow: [2, 4] },
      { Berserker: [4], rainbow: [2] },
    ]
    for (const exclusion of exclusions)
      for (let code = 0; code < choices.length ** 5; code++) {
        let digits = code
        const domains = Array.from({ length: 5 }, () => {
          const domain = choices[digits % choices.length]
          digits = Math.floor(digits / choices.length)
          return domain
        })
        let completions: ArtifactSetKey[][] = [[]]
        for (const domain of domains)
          completions = completions.flatMap((prefix) =>
            domain.map((value) => [...prefix, value])
          )
        const valid = completions.filter((completion) =>
          isArtifactSetCombinationAllowed(completion, exclusion)
        )
        const result = supportedArtifactSetDomains(
          domains.map((domain) => new Set(domain)),
          exclusion
        )
        if (valid.length) {
          expect(result).toBeDefined()
          for (const completion of valid)
            completion.forEach((value, i) =>
              expect(result![i].has(value)).toBe(true)
            )
        }
      }
  })

  test('agrees with checking every choice separately', () => {
    // the definition: narrow the slot to the set, then check the whole team
    const reference = (
      domains: readonly ReadonlySet<ArtifactSetKey>[],
      exclusion: ArtSetExclusion
    ) => {
      let current = domains.map((domain) => new Set(domain))
      while (true) {
        if (!areArtifactSetDomainsPossible(current, exclusion)) return undefined
        const next = current.map((domain, slot) =>
          domain.size === 1
            ? domain
            : new Set(
                [...domain].filter((key) =>
                  areArtifactSetDomainsPossible(
                    current.map((other, i) =>
                      i === slot ? new Set([key]) : other
                    ),
                    exclusion
                  )
                )
              )
        )
        if (next.every((domain, i) => domain.size === current[i].size))
          return next
        current = next
      }
    }
    let state = 1
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648
      return Math.floor((state / 2147483648) * n)
    }
    const keys = set('Adventurer', 'Berserker', 'Instructor', 'Gambler')
    const excluded = [[2], [4], [2, 4]]
    let rejected = 0
    let narrowed = 0
    for (let i = 0; i < 20000; i++) {
      const exclusion: ArtSetExclusion = {}
      for (const key of [...keys, 'rainbow' as const])
        if (random(2)) exclusion[key] = excluded[random(3)] as (2 | 4)[]
      const domains = Array.from({ length: 5 }, () => {
        const domain = new Set(keys.filter(() => random(2)))
        return domain.size ? domain : new Set([keys[random(4)]])
      })
      const expected = reference(domains, exclusion)
      const result = supportedArtifactSetDomains(domains, exclusion)
      expect(result?.map((domain) => [...domain])).toEqual(
        expected?.map((domain) => [...domain])
      )
      if (!expected) rejected++
      else if (expected.some((domain, s) => domain.size < domains[s].size))
        narrowed++
    }
    expect(rejected).toBeGreaterThan(100)
    expect(narrowed).toBeGreaterThan(100)
  })
})
