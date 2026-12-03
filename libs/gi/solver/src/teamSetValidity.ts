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

/** Conservative feasibility check for the set choices of five artifact slots. */
export function areArtifactSetDomainsPossible(
  domains: readonly ReadonlySet<ArtifactSetKey>[],
  exclusion?: ArtSetExclusion
): boolean {
  if (domains.length !== 5 || domains.some((domain) => domain.size === 0))
    return false
  for (const [set, excluded] of Object.entries(exclusion ?? {})) {
    if (set === 'rainbow') continue
    const minimum = domains.filter(
      (domain) => domain.size === 1 && domain.has(set as ArtifactSetKey)
    ).length
    const maximum = domains.filter((domain) =>
      domain.has(set as ArtifactSetKey)
    ).length
    if (
      ![...exclusionToAllowed(excluded)].some(
        (count) => count >= minimum && count <= maximum
      )
    )
      return false
  }
  if (domains.every((domain) => domain.size === 1))
    return isArtifactSetCombinationAllowed(
      domains.map((domain) => [...domain][0]),
      exclusion
    )
  return true
}

/** Remove set choices whose partial assignment cannot satisfy the exclusions. */
export function supportedArtifactSetDomains(
  domains: readonly ReadonlySet<ArtifactSetKey>[],
  exclusion?: ArtSetExclusion
): Set<ArtifactSetKey>[] | undefined {
  let current = domains.map((domain) => new Set(domain))
  while (true) {
    if (!areArtifactSetDomainsPossible(current, exclusion)) return undefined
    let changed = false
    const next = current.map((domain, slot) => {
      if (domain.size === 1) return domain
      return new Set(
        [...domain].filter((set) => {
          const forced = current.map((other, i) =>
            i === slot ? new Set([set]) : other
          )
          const possible = areArtifactSetDomainsPossible(forced, exclusion)
          if (!possible) changed = true
          return possible
        })
      )
    })
    if (!changed) return next
    current = next
  }
}
