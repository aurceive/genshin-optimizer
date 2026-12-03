import { objPathValue } from '@genshin-optimizer/common/util'
import {
  allArtifactSetKeys,
  allMainStatKeys,
  allSubstatKeys,
} from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  ICachedArtifact,
} from '@genshin-optimizer/gi/db'
import type { AnyNode, Data, NumNode, ReadNode } from '@genshin-optimizer/gi/wr'
import {
  allOperations,
  dataObjForArtifact,
  dynRead,
} from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'

const statKeys = [...new Set([...allMainStatKeys, ...allSubstatKeys])]
type Value = number | string | undefined

export type GraphNode = {
  operation: AnyNode['operation'] | 'dynamic' | 'missing'
  operands: number[]
  path?: readonly string[]
  accumulator?: ReadNode<number | string | undefined>['accu']
  value?: Value
  table?: Record<string, number>
  list?: readonly number[]
}

export type TeamDependencyGraph = {
  nodes: GraphNode[]
  roots: number[]
  dynamicKeys: string[]
  /** Missing numeric reads used as direct comparison operands; WR reads NaN. */
  nanComparisonReads?: readonly string[][]
  /** Other missing numeric reads; evaluation throws if reached. */
  unresolvedReads: readonly string[][]
}

export type ExtractedTeamDependencyGraph = TeamDependencyGraph & {
  nanComparisonReads: readonly string[][]
}

export type TeamGraphTarget = { teamCharId: string; customTarget: string }

export function artifactInputKey(
  teamCharId: string,
  kind: 'art' | 'artSet',
  key: string
): string {
  return JSON.stringify([teamCharId, kind, key])
}

function symbolicArtifacts(teamCharId: string): Data {
  return {
    art: Object.fromEntries(
      statKeys.map((key) => [
        key,
        dynRead(artifactInputKey(teamCharId, 'art', key)),
      ])
    ),
    artSet: Object.fromEntries(
      allArtifactSetKeys.map((key) => [
        key,
        dynRead(artifactInputKey(teamCharId, 'artSet', key)),
      ])
    ),
  }
}

/** Aggregate exactly the WR artifact contributions, including zero set counts. */
export function artifactInputValues(
  teamCharId: string,
  artifacts: ICachedArtifact[]
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const key of statKeys)
    result[artifactInputKey(teamCharId, 'art', key)] = 0
  for (const key of allArtifactSetKeys)
    result[artifactInputKey(teamCharId, 'artSet', key)] = 0
  for (const artifact of artifacts) {
    const contribution = dataObjForArtifact(artifact)
    for (const kind of ['art', 'artSet'] as const) {
      for (const [key, node] of Object.entries(contribution[kind] ?? {})) {
        if (
          kind === 'art' &&
          !statKeys.includes(key as (typeof statKeys)[number])
        )
          continue
        if (
          !node ||
          !('operation' in node) ||
          node.operation !== 'const' ||
          typeof node.value !== 'number'
        )
          throw new Error(`Unexpected artifact contribution ${kind}.${key}`)
        const input = artifactInputKey(teamCharId, kind, key)
        if (!(input in result))
          throw new Error(`Unsupported artifact key ${key}`)
        result[input] += node.value
      }
    }
  }
  return result
}

type Context = { layers: Data[]; children: Map<Data, Context> }
type Root = { node: NumNode; layers: Data[] }
export type GraphExtractionOptions = {
  maxNodes?: number
  allowUnresolvedReads?: boolean
}

/**
 * Expand WR reads and data contexts without evaluating or folding branches.
 * Layers are in UIData order (highest precedence first).
 */
export function extractDependencyGraph(
  roots: Root[],
  allowedDynamicKeys: ReadonlySet<string>,
  options: GraphExtractionOptions = {}
): ExtractedTeamDependencyGraph {
  const maxNodes = options.maxNodes ?? 100000
  const origin: Context = { layers: [], children: new Map() }
  function child(parent: Context, layer: Data): Context {
    let result = parent.children.get(layer)
    if (!result) {
      result = { layers: [layer, ...parent.layers], children: new Map() }
      parent.children.set(layer, result)
    }
    return result
  }
  const nodes: GraphNode[] = []
  const dynamicKeys = new Set<string>()
  const visited = new Map<Context, Map<AnyNode, number>>()
  const visiting = new Map<Context, Set<AnyNode>>()

  function visit(node: AnyNode, context: Context, depth: number): number {
    if (depth > 512) throw new Error('WR dependency graph exceeds depth limit')
    let cached = visited.get(context)
    if (!cached) visited.set(context, (cached = new Map()))
    const previous = cached.get(node)
    if (previous !== undefined) {
      if (visiting.get(context)?.has(node))
        throw new Error('Cyclic WR dependency')
      return previous
    }
    if (nodes.length >= maxNodes)
      throw new Error('WR dependency graph exceeds node limit')
    let active = visiting.get(context)
    if (!active) visiting.set(context, (active = new Set()))
    active.add(node)
    const id = nodes.length
    cached.set(node, id)
    const out: GraphNode = { operation: node.operation, operands: [] }
    nodes.push(out)
    const add = (n: AnyNode, c = context) => visit(n, c, depth + 1)

    switch (node.operation) {
      case 'const':
        out.value = node.value
        break
      case 'read': {
        out.path = node.path
        out.accumulator = node.accu
        if (node.path[0] === 'dyn') {
          if (node.path.length !== 2 || !allowedDynamicKeys.has(node.path[1]))
            throw new Error(`Unknown dynamic read ${node.path.join('.')}`)
          if (node.type !== 'number' || (node.accu && node.accu !== 'add'))
            throw new Error(`Unsupported dynamic read ${node.path.join('.')}`)
          out.operation = 'dynamic'
          dynamicKeys.add(node.path[1])
          break
        }
        if (node.path[0] === 'art' && node.path.length > 2)
          throw new Error(
            `Unsupported artifact identity read ${node.path.join('.')}`
          )
        const matches = context.layers
          .map((layer) => objPathValue(layer, node.path) as AnyNode | undefined)
          .filter((n): n is AnyNode => !!n)
        const selected = node.accu === undefined ? matches.slice(0, 1) : matches
        if (!selected.length && node.accu === undefined) {
          if (node.type === 'number') {
            // Some unreachable WR branches legitimately read absent values.
            out.operation = 'missing'
          } else {
            out.operation = 'const'
            out.value = undefined
          }
        } else {
          out.operands = selected.map((n) => add(n))
        }
        break
      }
      case 'data':
        out.operands = [
          add(
            node.operands[0],
            child(node.reset ? origin : context, node.data)
          ),
        ]
        break
      case 'lookup':
        out.operands = node.operands.map((n) => add(n))
        out.table = Object.fromEntries(
          Object.entries(node.table).map(([key, n]) => [key, add(n)])
        )
        break
      case 'subscript':
        out.operands = node.operands.map((n) => add(n))
        out.list = node.list
        break
      case 'add':
      case 'mul':
      case 'min':
      case 'max':
      case 'res':
      case 'sum_frac':
      case 'threshold':
      case 'match':
      case 'prio':
      case 'small':
        out.operands = node.operands.map((n) => add(n))
        break
      default:
        throw new Error(
          `Unsupported WR operation ${(node as AnyNode).operation}`
        )
    }
    active.delete(node)
    return id
  }

  const rootIds = roots.map(({ node, layers }) => {
    const context = [...layers].reverse().reduce(child, origin)
    return visit(node, context, 0)
  })
  const nanComparisons = new Set<number>()
  const unsupportedMissing = new Set<number>()
  for (const id of rootIds)
    if (nodes[id].operation === 'missing') unsupportedMissing.add(id)
  nodes.forEach((node) => {
    node.operands.forEach((id, i) => {
      if (nodes[id].operation !== 'missing') return
      if (node.operation === 'match' && i < 2) nanComparisons.add(id)
      else unsupportedMissing.add(id)
    })
    for (const id of Object.values(node.table ?? {}))
      if (nodes[id].operation === 'missing') unsupportedMissing.add(id)
  })
  const nanComparisonReads = [...nanComparisons].map((id) => [
    ...nodes[id].path!,
  ])
  const unresolvedReads = [...unsupportedMissing].map((id) => [
    ...nodes[id].path!,
  ])
  if (unresolvedReads.length && !options.allowUnresolvedReads)
    throw new Error(
      `Unresolved numeric reads in graph: ${unresolvedReads.length}; first: ${unresolvedReads[0].join('.')}`
    )
  return {
    nodes,
    roots: rootIds,
    dynamicKeys: [...dynamicKeys].sort(),
    nanComparisonReads,
    unresolvedReads,
  }
}

/** Evaluate lazily, so inactive branches cannot hide missing active inputs. */
export function evaluateDependencyGraph(
  graph: TeamDependencyGraph,
  values: Readonly<Record<string, number>>,
  options: {
    onNaNComparisonRead?: (path: readonly string[], nodeId: number) => void
  } = {}
): number[] {
  const cache = new Map<number, Value>()
  function evaluate(id: number): Value {
    if (cache.has(id)) return cache.get(id)
    const node = graph.nodes[id]
    if (!node) throw new Error(`Missing graph node ${id}`)
    const op = node.operands
    const num = (i: number) => {
      const value = evaluate(i)
      if (typeof value !== 'number' || Number.isNaN(value))
        throw new Error(`Expected number at graph node ${i}`)
      return value
    }
    let value: Value
    switch (node.operation) {
      case 'const':
        value = node.value
        break
      case 'dynamic': {
        const key = node.path![1]
        const property = Object.getOwnPropertyDescriptor(values, key)
        if (!property || !Number.isFinite(property.value))
          throw new Error(`Missing or invalid dynamic input ${key}`)
        value = property.value
        break
      }
      case 'missing':
        throw new Error(`Unresolved numeric read ${node.path?.join('.')}`)
      case 'read':
        if (!node.accumulator) value = evaluate(op[0])
        else if (node.accumulator === 'small') {
          value = smallest(op.map(evaluate))
        } else value = allOperations[node.accumulator](op.map(num))
        break
      case 'data':
        value = evaluate(op[0])
        break
      case 'lookup': {
        const key = evaluate(op[0])
        const selected = node.table?.[String(key)] ?? op[1]
        if (selected === undefined)
          throw new Error(`Unresolved lookup ${String(key)}`)
        value = evaluate(selected)
        break
      }
      case 'match': {
        // UIData._read returns NaN for an absent non-accumulating numeric read.
        // Both comparison operands are evaluated before WR chooses a branch.
        const comparisonOperand = (id: number) => {
          const operand = graph.nodes[id]
          if (operand?.operation !== 'missing') return evaluate(id)
          options.onNaNComparisonRead?.(operand.path!, id)
          return Number.NaN
        }
        const left = comparisonOperand(op[0])
        const right = comparisonOperand(op[1])
        value = evaluate(left === right ? op[2] : op[3])
        break
      }
      case 'threshold':
        value = evaluate(num(op[0]) >= num(op[1]) ? op[2] : op[3])
        break
      case 'prio': {
        value = undefined
        for (const i of op) {
          value = evaluate(i)
          if (value !== undefined) break
        }
        break
      }
      case 'small': {
        value = smallest(op.map(evaluate))
        break
      }
      case 'subscript':
        value = node.list?.[num(op[0])]
        if (value === undefined) throw new Error('Unresolved subscript')
        break
      case 'add':
      case 'mul':
      case 'min':
      case 'max':
      case 'res':
      case 'sum_frac':
        value = allOperations[node.operation](op.map(num))
        break
      default:
        throw new Error(`Unsupported graph operation ${node.operation}`)
    }
    if (typeof value === 'number' && Number.isNaN(value))
      throw new Error(`Non-numeric WR result at graph node ${id}`)
    cache.set(id, value)
    return value
  }
  return graph.roots.map((root) => {
    const value = evaluate(root)
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error('Graph result is not finite')
    return value
  })
}

function smallest(values: Value[]): string | undefined {
  let smallest: string | undefined
  for (const candidate of values) {
    if (candidate !== undefined && typeof candidate !== 'string')
      throw new Error('Expected string in WR smallest operation')
    if (smallest === undefined || (candidate && candidate < smallest))
      smallest = candidate
  }
  return smallest
}

/**
 * Build a pre-fold graph for named custom targets, with every member dynamic.
 * Dynamic keys include reads in inactive branches; unresolvedReads identifies
 * missing numeric reads in any branch. Extraction rejects them by default; if
 * explicitly allowed, evaluation still throws when an unresolved read is reached.
 * nanComparisonReads lists missing numeric reads modeled as WR's NaN when used
 * directly in a match; the missing nodes remain present in the raw graph.
 * Artifact identity reads and unsupported or cyclic structures are rejected.
 */
export function extractTeamDependencyGraph(
  database: ArtCharDatabase,
  teamId: string,
  targets: TeamGraphTarget[],
  options: GraphExtractionOptions = {}
): ExtractedTeamDependencyGraph {
  const team = database.teams.get(teamId)
  if (!team?.loadoutData.length || !targets.length)
    throw new Error('Team and targets are required')
  const override: Record<string, { art: Data }> = {}
  const allowed = new Set<string>()
  const characters = new Set<string>()
  for (const loadout of team.loadoutData) {
    const member = loadout && database.teamChars.get(loadout.teamCharId)
    if (!loadout || !member) throw new Error('Incomplete team')
    if (loadout.teamCharId in override) throw new Error('Duplicate team member')
    if (characters.has(member.key)) throw new Error('Duplicate character key')
    characters.add(member.key)
    override[loadout.teamCharId] = {
      art: symbolicArtifacts(loadout.teamCharId),
    }
    for (const key of statKeys)
      allowed.add(artifactInputKey(loadout.teamCharId, 'art', key))
    for (const key of allArtifactSetKeys)
      allowed.add(artifactInputKey(loadout.teamCharId, 'artSet', key))
  }
  const roots = targets.map(({ teamCharId, customTarget }) => {
    const member = database.teamChars.get(teamCharId)
    if (!member || !(teamCharId in override))
      throw new Error(`Unknown team member ${teamCharId}`)
    const indices = member.customMultiTargets.flatMap((t, i) =>
      t.name === customTarget ? [i] : []
    )
    if (indices.length !== 1)
      throw new Error(`Expected exactly one custom target ${customTarget}`)
    const teamCalc = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      teamCharId,
      0,
      override
    )
    if (!teamCalc || [...characters].some((key) => !(key in teamCalc)))
      throw new Error('Calculator omitted a team member')
    const calc = teamCalc[member.key]?.target
    const node = calc?.data[0]?.display?.['custom']?.[indices[0]]
    if (!calc || !node)
      throw new Error(`Cannot resolve custom target ${customTarget}`)
    const spec = member.customMultiTargets[indices[0]]
    const checkTarget = (target: CustomTarget) => {
      const path = target.path.flatMap((step) =>
        step === 'meta' ? [] : step === 'ops' ? ['operands'] : [step]
      )
      const candidate =
        path[0] === 'teamBuff'
          ? path[1] && objPathValue(calc.data[0].teamBuff, path[1].split(':'))
          : objPathValue(calc.data[0].display, path)
      if (
        !candidate ||
        typeof candidate !== 'object' ||
        !('operation' in candidate)
      )
        throw new Error(
          `Unresolved custom target path ${target.path.join('.')}`
        )
    }
    if (spec.expression) {
      for (const unit of [
        ...spec.expression,
        ...(spec.functions ?? []).flatMap((fn) => fn.expression),
      ])
        if (unit.type === 'target') checkTarget(unit.target)
    } else spec.targets.forEach(checkTarget)
    return { node, layers: calc.data }
  })
  return extractDependencyGraph(roots, allowed, options)
}
