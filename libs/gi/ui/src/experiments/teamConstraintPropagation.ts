/** Components of the variable/item incidence graph; no item crosses components. */
export function candidateComponents(
  domains: readonly (readonly string[])[]
): number[][] {
  const parent = domains.map((_, i) => i)
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const firstOwner = new Map<string, number>()
  domains.forEach((domain, i) => {
    for (const id of domain) {
      const owner = firstOwner.get(id)
      if (owner === undefined) firstOwner.set(id, i)
      else parent[root(i)] = root(owner)
    }
  })
  const components = new Map<number, number[]>()
  domains.forEach((_, i) => {
    const r = root(i)
    const component = components.get(r) ?? []
    component.push(i)
    components.set(r, component)
  })
  return [...components.values()]
}

/**
 * Remove every choice that cannot occur in any all-different assignment.
 * The matching's alternating graph identifies supported choices without
 * constructing a separate matching for every candidate. A domain that loses
 * nothing is returned as is.
 */
export function matchingSupportedDomains(
  domains: readonly (readonly string[])[]
): (readonly string[])[] | undefined {
  const components = candidateComponents(domains)
  const result: (readonly string[])[] = Array(domains.length)
  for (const component of components) {
    const supported = matchingComponent(component.map((i) => domains[i]))
    if (!supported) return undefined
    component.forEach((variable, i) => {
      result[variable] = supported[i]
    })
  }
  return result
}

function matchingComponent(
  domains: readonly (readonly string[])[]
): (readonly string[])[] | undefined {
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
  return domains.map((domain, variable) => {
    const supported = domain.filter((id) => {
      const assigned = owner.get(id)
      return (
        assigned === undefined ||
        assigned === variable ||
        reachable[assigned][variable] ||
        reachesFree[assigned]
      )
    })
    return supported.length === domain.length ? domain : supported
  })
}
