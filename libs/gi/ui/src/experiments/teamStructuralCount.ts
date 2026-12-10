import {
  createSearchSpace,
  type RegionVariable,
  type SearchRegion,
} from './teamSearchSpace'

/** Counts injective selections from independent variable domains. */
export function countDistinctAssignments(
  domains: readonly (readonly string[])[]
): bigint {
  if (domains.length > 16)
    throw new Error('Distinct assignment count supports at most 16 variables')
  const eligible = new Map<string, number>()
  domains.forEach((domain, variable) => {
    if (new Set(domain).size !== domain.length)
      throw new Error('Duplicate candidate in counting domain')
    for (const id of domain)
      eligible.set(id, (eligible.get(id) ?? 0) | (1 << variable))
  })
  const counts = Array<bigint>(1 << domains.length).fill(BigInt(0))
  counts[0] = BigInt(1)
  for (const mask of eligible.values())
    for (let assigned = counts.length - 1; assigned >= 0; assigned--) {
      if (counts[assigned] === BigInt(0)) continue
      let available = mask & ~assigned
      while (available) {
        const bit = available & -available
        counts[assigned | bit] += counts[assigned]
        available ^= bit
      }
    }
  return counts[counts.length - 1]
}

/**
 * Counts unique-ID points in disjoint Cartesian regions when item domains in
 * different slots are disjoint. Other team restrictions are not counted.
 */
export function countStructuralRegionPoints(
  variables: readonly RegionVariable[],
  regions: readonly SearchRegion[]
): bigint {
  const space = createSearchSpace(variables)
  const itemSlots = new Map<string, number>()
  const slots = new Map<number, number[]>()
  variables.forEach(({ slot, candidates }, i) => {
    const indices = slots.get(slot) ?? []
    indices.push(i)
    slots.set(slot, indices)
    for (const id of candidates) {
      const previous = itemSlots.get(id)
      if (previous !== undefined && previous !== slot)
        throw new Error('Candidate occurs in different slots')
      itemSlots.set(id, slot)
    }
  })
  let total = BigInt(0)
  for (const [i, region] of regions.entries()) {
    space.validateRegion(region)
    for (let j = 0; j < i; j++)
      if (space.regionsOverlap(region, regions[j]))
        throw new Error('Overlapping counting regions')
    let count = BigInt(1)
    for (const indices of slots.values()) {
      const domains = indices.map((index) => {
        const [start, end] = region[index]
        return variables[index].candidates.slice(start, end)
      })
      count *= countDistinctAssignments(domains)
    }
    total += count
  }
  return total
}
