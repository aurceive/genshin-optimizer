import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import { exclusionToAllowed } from './common.js'

/** Whether a five-piece artifact set combination satisfies its exclusions. */
export function isArtifactSetCombinationAllowed(
  artifactSets: readonly ArtifactSetKey[],
  exclusion?: ArtSetExclusion
): boolean {
  if (artifactSets.length !== 5) return false

  const counts = new Map<string, number>()
  for (const set of artifactSets) counts.set(set, (counts.get(set) ?? 0) + 1)

  const rainbowCount = [...counts.values()].filter(
    (count) => count === 1
  ).length
  if (!exclusionToAllowed(exclusion?.rainbow).has(rainbowCount)) return false

  for (const [set, excludedCounts] of Object.entries(exclusion ?? {})) {
    if (set === 'rainbow') continue
    if (!exclusionToAllowed(excludedCounts).has(counts.get(set) ?? 0))
      return false
  }

  return true
}
