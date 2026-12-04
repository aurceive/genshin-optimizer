import type { SearchAssignment } from './teamSearchTypes'

export type LocalMemberDomain = {
  member: string
  domains: readonly (readonly string[])[]
  /** Reject only when no structural completion exists. */
  possible?: (
    ids: readonly string[],
    remaining: readonly (readonly string[])[]
  ) => boolean
  /** Reject only when the completed local assignment is structurally invalid. */
  allowed: (ids: readonly string[]) => boolean
}

/**
 * Experimentally construct and join complete local choices lazily.
 * This generator has no persisted frontier and does not prove a top-N.
 */
export function* enumerateLocalTeams(
  members: readonly LocalMemberDomain[]
): Generator<SearchAssignment> {
  const names = new Set<string>()
  for (const { member, domains } of members) {
    if (!member || names.has(member)) throw new Error('Duplicate local member')
    names.add(member)
    if (!domains.length) throw new Error('Local member has no slots')
    for (const domain of domains)
      if (new Set(domain).size !== domain.length)
        throw new Error('Duplicate local candidate')
  }
  if (!members.length) throw new Error('Search requires local members')
  const used = new Set<string>()
  const assignment: SearchAssignment = Object.create(null)

  function* visitMember(index: number): Generator<SearchAssignment> {
    if (index === members.length) {
      yield Object.fromEntries(
        Object.entries(assignment).map(([member, ids]) => [member, [...ids]])
      )
      return
    }
    const { member, domains, allowed, possible } = members[index]
    const ids: string[] = []
    function* visitSlot(slot: number): Generator<SearchAssignment> {
      if (slot === domains.length) {
        if (allowed(ids)) {
          assignment[member] = [...ids]
          try {
            yield* visitMember(index + 1)
          } finally {
            delete assignment[member]
          }
        }
        return
      }
      for (const id of domains[slot]) {
        if (used.has(id)) continue
        used.add(id)
        ids.push(id)
        try {
          const remaining = domains
            .slice(slot + 1)
            .map((domain) => domain.filter((candidate) => !used.has(candidate)))
          if (!possible || possible(ids, remaining)) yield* visitSlot(slot + 1)
        } finally {
          ids.pop()
          used.delete(id)
        }
      }
    }
    yield* visitSlot(0)
  }
  yield* visitMember(0)
}
