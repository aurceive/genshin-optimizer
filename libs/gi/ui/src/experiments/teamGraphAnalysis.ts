import type { TeamDependencyGraph } from './teamDependencyGraph'
import { evaluateDependencyGraph } from './teamDependencyGraph'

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

/**
 * Probe a graph root using one member's artifact inputs. This is diagnostic:
 * it neither proves the graph matches the calculator nor rejects search regions.
 */
export function createLocalConstraintProbe(
  graph: TeamDependencyGraph,
  rootIndex: number,
  member: string
): (inputs: Readonly<Record<string, number>>) => number {
  if (
    !Number.isSafeInteger(rootIndex) ||
    rootIndex < 0 ||
    rootIndex >= graph.roots.length
  )
    throw new Error('Invalid graph root')
  const dependencies = collectRootDependencies(graph)[rootIndex]
  if (dependencies.unresolvedReads.length)
    throw new Error('Local constraint has unresolved reads')
  for (const key of dependencies.dynamicKeys) {
    const parsed: unknown = JSON.parse(key)
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 3 ||
      parsed[0] !== member ||
      (parsed[1] !== 'art' && parsed[1] !== 'artSet') ||
      typeof parsed[2] !== 'string'
    )
      throw new Error('Constraint is not local to the requested member')
  }
  const localGraph = { ...graph, roots: [graph.roots[rootIndex]] }
  return (inputs) => evaluateDependencyGraph(localGraph, inputs)[0]
}
