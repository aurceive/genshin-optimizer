import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import type { ArtSetExclusion } from '@genshin-optimizer/gi/db'
import { exclusionToAllowed } from '@genshin-optimizer/gi/solver'
import type { RegionVariable, SearchRegion } from './teamSearchSpace'

/**
 * Sufficient condition: at most one singleton is permitted, and only one
 * available set may occur more than once. Any valid five-piece assignment
 * must therefore contain at least four pieces of that set.
 */
export function inferRequiredFourPieceSet(
  domains: readonly ReadonlySet<ArtifactSetKey>[],
  exclusion?: ArtSetExclusion
): ArtifactSetKey | undefined {
  if (domains.length !== 5 || domains.some((domain) => !domain.size))
    return undefined
  const rainbow = exclusionToAllowed(exclusion?.rainbow)
  if ([2, 3, 4, 5].some((count) => rainbow.has(count))) return undefined
  const exclusions = new Map<string, (2 | 4)[]>(Object.entries(exclusion ?? {}))
  const allSets = new Set(domains.flatMap((domain) => [...domain]))
  const repeated = [...allSets].filter((set) => {
    const allowed = exclusionToAllowed(exclusions.get(set))
    return [2, 3, 4, 5].some((count) => allowed.has(count))
  })
  if (repeated.length !== 1) return undefined
  const required = repeated[0]
  const allowed = exclusionToAllowed(exclusions.get(required))
  if (!allowed.has(4) && !allowed.has(5)) return undefined
  if (domains.filter((domain) => domain.has(required)).length < 4)
    return undefined
  return required
}

/** Supports exactly the choices that can occur with at least four required sets. */
export function supportedRequiredFourPieceDomains(
  domains: readonly ReadonlySet<ArtifactSetKey>[],
  required: ArtifactSetKey
): Set<ArtifactSetKey>[] | undefined {
  if (domains.length !== 5 || domains.some((domain) => !domain.size))
    return undefined
  const possible = domains.filter((domain) => domain.has(required)).length
  if (possible < 4) return undefined
  return domains.map((domain) =>
    possible === 4 && domain.has(required)
      ? new Set([required])
      : new Set(domain)
  )
}

/**
 * Partition all assignments satisfying the inferred requirements into
 * disjoint four-plus-one and five-piece Cartesian regions.
 */
export function requiredFourPieceFrontier(
  variables: readonly RegionVariable[],
  requirements: ReadonlyMap<string, ArtifactSetKey>
): SearchRegion[] {
  let frontier: SearchRegion[] = [
    variables.map(({ candidates }) => [0, candidates.length]),
  ]
  for (const [member, required] of requirements) {
    const positions = variables.flatMap((variable, i) =>
      variable.member === member ? [i] : []
    )
    if (
      positions.length !== 5 ||
      new Set(positions.map((i) => variables[i].slot)).size !== 5
    )
      throw new Error('Four-piece requirement needs five distinct slots')
    const boundaries = positions.map((i) => {
      const { candidates, groups } = variables[i]
      if (!groups || groups.length !== candidates.length)
        throw new Error('Four-piece requirement needs candidate set groups')
      const firstOther = groups.findIndex((group) => group !== required)
      const boundary = firstOther < 0 ? groups.length : firstOther
      if (groups.slice(boundary).some((group) => group === required))
        throw new Error('Required set must precede all other sets')
      return boundary
    })
    const next: SearchRegion[] = []
    for (const region of frontier)
      for (let offSlot = -1; offSlot < 5; offSlot++) {
        const part = region.map(
          ([start, end]) => [start, end] as [number, number]
        )
        positions.forEach((i, slot) => {
          const boundary = boundaries[slot]
          part[i] =
            slot === offSlot
              ? [boundary, variables[i].candidates.length]
              : [0, boundary]
        })
        if (part.every(([start, end]) => start < end)) next.push(part)
      }
    frontier = next
  }
  return frontier
}
