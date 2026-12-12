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

/**
 * Remove set choices whose partial assignment cannot satisfy the exclusions:
 * a set stays in a slot when `areArtifactSetDomainsPossible` holds with the
 * slot narrowed to it, repeated until nothing changes. That check only looks
 * at how many slots must and how many can hold each restricted set, so all
 * choices of a slot are decided together instead of one check per choice.
 */
export function supportedArtifactSetDomains(
  domains: readonly ReadonlySet<ArtifactSetKey>[],
  exclusion?: ArtSetExclusion
): Set<ArtifactSetKey>[] | undefined {
  const rules = Object.entries(exclusion ?? {}).flatMap(([set, excluded]) =>
    set === 'rainbow'
      ? []
      : [
          {
            set: set as ArtifactSetKey,
            allowed: [...exclusionToAllowed(excluded)],
          },
        ]
  )
  const within = (allowed: readonly number[], min: number, max: number) =>
    allowed.some((count) => count >= min && count <= max)
  let current = domains.map((domain) => new Set(domain))
  while (true) {
    if (!areArtifactSetDomainsPossible(current, exclusion)) return undefined
    const bounds = rules.map(({ set, allowed }) => {
      let min = 0
      let max = 0
      for (const domain of current)
        if (domain.has(set)) {
          max++
          if (domain.size === 1) min++
        }
      return { set, allowed, min, max }
    })
    const open = current.filter((domain) => domain.size > 1).length
    let changed = false
    const next = current.map((domain, slot) => {
      if (domain.size === 1) return domain
      // restricted sets that fail unless this slot holds them
      const needed = bounds.filter(
        ({ set, allowed, min, max }) =>
          !within(allowed, min, domain.has(set) ? max - 1 : max)
      )
      const full = new Set(
        bounds.flatMap(({ set, allowed, min, max }) =>
          within(allowed, min + 1, max) ? [] : [set]
        )
      )
      const result = new Set<ArtifactSetKey>()
      for (const set of domain)
        if (
          !full.has(set) &&
          needed.every((bound) => bound.set === set) &&
          // the last open slot completes the build: check it exactly
          (open > 1 ||
            isArtifactSetCombinationAllowed(
              current.map((other, i) => (i === slot ? set : [...other][0])),
              exclusion
            ))
        )
          result.add(set)
      if (result.size !== domain.size) changed = true
      return result
    })
    if (!changed) return next
    current = next
  }
}
