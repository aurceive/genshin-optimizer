import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import { exclusionToAllowed } from '@genshin-optimizer/gi/solver'
import type { SetRules } from '@genshin-optimizer/gi/team-solver'

/** The set filter of a member as rules; undefined if it excludes nothing. */
export function artifactSetRules(
  exclusion: ArtSetExclusion
): SetRules | undefined {
  const { rainbow, ...sets } = exclusion
  const excluded = Object.entries(sets).filter(([, counts]) => counts.length)
  if (!excluded.length && !rainbow?.length) return undefined
  return {
    sets: Object.fromEntries(
      excluded.map(([set, counts]) => [set, [...exclusionToAllowed(counts)]])
    ),
    rainbow: [...exclusionToAllowed(rainbow)],
  }
}
