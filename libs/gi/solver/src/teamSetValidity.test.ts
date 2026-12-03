import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import { isArtifactSetCombinationAllowed } from './teamSetValidity.js'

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
