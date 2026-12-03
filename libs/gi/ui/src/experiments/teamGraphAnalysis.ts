import type { TeamDependencyGraph } from './teamDependencyGraph'

export type RootDependencies = {
  dynamicKeys: string[]
  nanComparisonReads: string[][]
  unresolvedReads: string[][]
}

/**
 * Collect possible dependencies from every branch of each root.
 * Unresolved reads prevent this from proving absence of other dependencies.
 */
export function collectRootDependencies(
  graph: TeamDependencyGraph
): RootDependencies[] {
  return graph.roots.map((root) => {
    const visited = new Set<number>()
    const active = new Set<number>()
    const dynamicKeys = new Set<string>()
    const nanComparisonReads = new Map<string, string[]>()
    const unresolvedReads = new Map<string, string[]>()

    function visit(id: number, comparisonOperand = false) {
      if (active.has(id)) throw new Error(`Cyclic graph at node ${id}`)
      const node = graph.nodes[id]
      if (!node) throw new Error(`Missing graph node ${id}`)
      if (node.operation === 'missing') {
        if (!node.path) throw new Error(`Missing read path at node ${id}`)
        const reads = comparisonOperand ? nanComparisonReads : unresolvedReads
        reads.set(JSON.stringify(node.path), [...node.path])
      }
      if (visited.has(id)) return
      active.add(id)

      if (node.operation === 'dynamic') {
        if (node.path?.length !== 2 || node.path[0] !== 'dyn')
          throw new Error(`Invalid dynamic read at node ${id}`)
        dynamicKeys.add(node.path[1])
      }

      node.operands.forEach((child, i) =>
        visit(child, node.operation === 'match' && i < 2)
      )
      for (const child of Object.values(node.table ?? {})) visit(child)
      active.delete(id)
      visited.add(id)
    }

    visit(root)
    return {
      dynamicKeys: [...dynamicKeys].sort(),
      nanComparisonReads: [...nanComparisonReads.values()].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      ),
      unresolvedReads: [...unresolvedReads.values()].sort((a, b) =>
        JSON.stringify(a).localeCompare(JSON.stringify(b))
      ),
    }
  })
}
