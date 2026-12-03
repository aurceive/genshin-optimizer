/**
 * Remove every choice that cannot occur in any all-different assignment.
 * The matching's alternating graph identifies supported choices without
 * constructing a separate matching for every candidate.
 */
export function matchingSupportedDomains(
  domains: readonly (readonly string[])[]
): string[][] | undefined {
  const owner = new Map<string, number>()
  function augment(variable: number, seen: Set<string>): boolean {
    for (const id of domains[variable]) {
      if (seen.has(id)) continue
      seen.add(id)
      const previous = owner.get(id)
      if (previous === undefined || augment(previous, seen)) {
        owner.set(id, variable)
        return true
      }
    }
    return false
  }
  const order = domains
    .map((_, i) => i)
    .sort((a, b) => domains[a].length - domains[b].length)
  if (!order.every((variable) => augment(variable, new Set()))) return undefined

  const reachable = domains.map((_, i) => domains.map((__, j) => i === j))
  const hasFree = domains.map((domain) => domain.some((id) => !owner.has(id)))
  domains.forEach((domain, i) => {
    for (const id of domain) {
      const assigned = owner.get(id)
      if (assigned !== undefined) reachable[i][assigned] = true
    }
  })
  for (let k = 0; k < domains.length; k++)
    for (let i = 0; i < domains.length; i++)
      if (reachable[i][k])
        for (let j = 0; j < domains.length; j++)
          reachable[i][j] ||= reachable[k][j]

  const reachesFree = reachable.map((row) =>
    row.some((connected, i) => connected && hasFree[i])
  )
  return domains.map((domain, variable) =>
    domain.filter((id) => {
      const assigned = owner.get(id)
      return (
        assigned === undefined ||
        assigned === variable ||
        reachable[assigned][variable] ||
        reachesFree[assigned]
      )
    })
  )
}
