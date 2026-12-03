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
})
