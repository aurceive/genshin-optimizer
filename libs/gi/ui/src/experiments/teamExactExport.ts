import {
  allArtifactSetKeys,
  allArtifactSlotKeys,
  allMainStatKeys,
  allSubstatKeys,
} from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase, ICachedArtifact } from '@genshin-optimizer/gi/db'
import type { Data, NumNode, OptNode } from '@genshin-optimizer/gi/wr'
import { dataObjForArtifact, dynRead, optimize } from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'
import type { TeamTarget, TeamTargetSpec } from './teamCandidate'
import {
  createTeamCandidateEvaluator,
  resolveTeamTargetSpec,
} from './teamCandidate'
import { teamExpressionNode } from './teamExpression'

const statKeys = [...new Set([...allMainStatKeys, ...allSubstatKeys])]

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

/**
 * Compile team custom targets into straight-line JS over a flat input vector.
 * Inputs are per-member aggregated artifact stats and set counts, exactly the
 * values WR derives from `dataObjForArtifact`. Folding uses WR `optimize`, so
 * the result must still be compared with the reference calculator.
 */
export function compileTeamTargets(
  database: ArtCharDatabase,
  teamId: string,
  targets: TeamTargetSpec[]
) {
  const team = database.teams.get(teamId)
  if (!team) throw new Error('Missing team')
  const override: Record<string, { art: Data }> = {}
  for (const loadout of team.loadoutData) {
    if (!loadout) throw new Error('Incomplete team')
    const id = loadout.teamCharId
    const art: Record<string, NumNode> = {}
    const artSet: Record<string, NumNode> = {}
    // every stat key an artifact can contribute (see artifactInputValues)
    for (const key of statKeys)
      art[key] = dynRead(artifactInputKey(id, 'art', key))
    for (const key of allArtifactSetKeys)
      artSet[key] = dynRead(artifactInputKey(id, 'artSet', key))
    override[id] = { art: { art, artSet } as unknown as Data }
  }
  const members = team.loadoutData.map((loadout) => ({
    teamCharId: loadout!.teamCharId,
    characterKey: database.teamChars.get(loadout!.teamCharId)!.key as string,
  }))
  const leafNodes = new Map<string, OptNode>()
  const leafNode = ({ teamCharId, customTarget }: TeamTarget): OptNode => {
    const key = JSON.stringify([teamCharId, customTarget])
    if (!leafNodes.has(key))
      leafNodes.set(key, compileMemberTarget(teamCharId, customTarget))
    return leafNodes.get(key)!
  }
  const nodes = targets.map((spec) => {
    const { leaves, expression } = resolveTeamTargetSpec(spec, members)
    if (!expression) return leafNode(leaves[0])
    const node = teamExpressionNode(expression, (character, customTarget) =>
      leafNode({
        teamCharId: members.find((m) => m.characterKey === character)!
          .teamCharId,
        customTarget,
      })
    )
    const [opt] = optimize([node], {}, ({ path: [p] }) => p !== 'dyn')
    return opt
  })
  function compileMemberTarget(teamCharId: string, customTarget: string) {
    const member = database.teamChars.get(teamCharId)!
    const index = member.customMultiTargets.findIndex(
      (t) => t.name === customTarget
    )
    if (index < 0)
      throw new Error(`Unknown custom target ${customTarget} of ${member.key}`)
    const calc = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      teamCharId,
      0,
      override
    )![member.key]!.target
    const node = calc.data[0].display!['custom']![index] as NumNode
    const [opt] = optimize([node], calc.data[0], ({ path: [p] }) => p !== 'dyn')
    return opt
  }
  // code generation
  const keys: string[] = []
  const keyIndex = new Map<string, number>()
  const names = new Map<OptNode, string>()
  let body = ''
  let i = 0
  function visit(n: OptNode): string {
    const cached = names.get(n)
    if (cached) return cached
    let expr: string
    switch (n.operation) {
      case 'const':
        names.set(n, `(${n.value})`)
        return `(${n.value})`
      case 'read': {
        if (n.path[0] !== 'dyn') throw new Error(`Unfolded read ${n.path}`)
        const key = n.path[1]
        if (!keyIndex.has(key)) keyIndex.set(key, keys.push(key) - 1)
        expr = `v[${keyIndex.get(key)}]`
        break
      }
      case 'add':
      case 'mul':
        expr = n.operands.map(visit).join(n.operation === 'add' ? '+' : '*')
        break
      case 'min':
      case 'max':
        expr = `Math.${n.operation}(${n.operands.map(visit).join(',')})`
        break
      case 'threshold': {
        const [a, b, c, d] = n.operands.map(visit)
        expr = `(${a}>=${b})?${c}:${d}`
        break
      }
      case 'res':
        expr = `res(${visit(n.operands[0])})`
        break
      case 'sum_frac': {
        const [a, b] = n.operands.map(visit)
        expr = `${a}/(${a}+${b})`
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    const name = `x${i++}`
    body += `const ${name}=${expr};\n`
    names.set(n, name)
    return name
  }
  const outs = nodes.map(visit)
  const source = `function res(r){if(r<0)return 1-r/2;else if(r>=0.75)return 1/(r*4+1);return 1-r}\nreturn function(v){\n${body}return [${outs.join(',')}]\n}`
  return { keys, source, nodes }
}

export function instantiateCompiled(source: string) {
  return new Function(source)() as (v: Float64Array) => number[]
}

/** 1: nondecreasing, -1: nonincreasing, 2: unknown; absent: independent. */
export type Signs = Map<string, 1 | -1 | 2>
type Interval = [number, number]

function combine(a: 1 | -1 | 2 | undefined, b: 1 | -1 | 2 | undefined) {
  if (a === undefined) return b
  if (b === undefined) return a
  return a === b ? a : 2
}
function merge(target: Signs, source: Signs, flip = false) {
  for (const [k, s] of source) {
    const t = flip && s !== 2 ? (-s as 1 | -1) : s
    target.set(k, combine(target.get(k), t)!)
  }
}

/**
 * Sound monotonicity analysis of folded WR formulas over input intervals.
 * The result says, per input, whether each root is provably nondecreasing,
 * nonincreasing, or unknown in that input while the others stay fixed.
 * Every rule is conservative: undecidable cases yield 2 (unknown).
 */
export function analyzeMonotonicity(
  roots: OptNode[],
  bounds: (key: string) => Interval
): { signs: Signs; interval: Interval }[] {
  const memo = new Map<OptNode, { signs: Signs; interval: Interval }>()
  function visit(n: OptNode): { signs: Signs; interval: Interval } {
    const cached = memo.get(n)
    if (cached) return cached
    const signs: Signs = new Map()
    let interval: Interval
    const ops = (n.operands as OptNode[]).map(visit)
    switch (n.operation) {
      case 'const':
        interval = [n.value, n.value]
        break
      case 'read':
        interval = bounds(n.path[1])
        signs.set(n.path[1], 1)
        break
      case 'add':
        interval = ops.reduce<Interval>(
          (a, { interval: b }) => [a[0] + b[0], a[1] + b[1]],
          [0, 0]
        )
        ops.forEach((o) => merge(signs, o.signs))
        break
      case 'mul': {
        interval = ops.reduce<Interval>(
          (a, { interval: b }) => {
            const c = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]
            return [Math.min(...c), Math.max(...c)]
          },
          [1, 1]
        )
        ops.forEach((o, i) => {
          if (!o.signs.size) return
          // sign of the product of the other operands
          const others = ops.filter((_, j) => j !== i)
          const nonneg = others.every(({ interval: [lo] }) => lo >= 0)
          const negatives = others.filter(({ interval: [, hi] }) => hi <= 0)
          const definite = others.every(
            ({ interval: [lo, hi] }) => lo >= 0 || hi <= 0
          )
          if (nonneg) merge(signs, o.signs)
          else if (definite) merge(signs, o.signs, negatives.length % 2 === 1)
          else for (const k of o.signs.keys()) signs.set(k, 2)
        })
        break
      }
      case 'min':
      case 'max':
        interval = [
          Math[n.operation](...ops.map(({ interval: [lo] }) => lo)),
          Math[n.operation](...ops.map(({ interval: [, hi] }) => hi)),
        ]
        ops.forEach((o) => merge(signs, o.signs))
        break
      case 'threshold': {
        const [value, threshold, pass, fail] = ops
        interval = [
          Math.min(pass.interval[0], fail.interval[0]),
          Math.max(pass.interval[1], fail.interval[1]),
        ]
        merge(signs, pass.signs)
        merge(signs, fail.signs)
        const switchSigns: Signs = new Map()
        merge(switchSigns, value.signs)
        merge(switchSigns, threshold.signs, true)
        if (switchSigns.size) {
          // raising `value` can only switch fail -> pass
          if (pass.interval[0] >= fail.interval[1]) merge(signs, switchSigns)
          else if (pass.interval[1] <= fail.interval[0])
            merge(signs, switchSigns, true)
          else for (const k of switchSigns.keys()) signs.set(k, 2)
        }
        break
      }
      case 'res': {
        // res is continuous and nonincreasing on the whole real line
        const r = (x: number) =>
          x < 0 ? 1 - x / 2 : x >= 0.75 ? 1 / (x * 4 + 1) : 1 - x
        interval = [r(ops[0].interval[1]), r(ops[0].interval[0])]
        merge(signs, ops[0].signs, true)
        break
      }
      case 'sum_frac': {
        const [a, b] = ops
        if (a.interval[0] >= 0 && b.interval[0] > 0) {
          interval = [
            a.interval[0] / (a.interval[0] + b.interval[1]),
            a.interval[1] / (a.interval[1] + b.interval[0]),
          ]
          merge(signs, a.signs)
          merge(signs, b.signs, true)
        } else {
          interval = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]
          for (const k of [...a.signs.keys(), ...b.signs.keys()])
            signs.set(k, 2)
        }
        break
      }
      default:
        throw new Error(`Unsupported op ${(n as OptNode).operation}`)
    }
    const result = { signs, interval }
    memo.set(n, result)
    return result
  }
  return roots.map(visit)
}

export function exportExactProblem(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[]
) {
  const evaluator = createTeamCandidateEvaluator(
    database,
    teamId,
    objective,
    constraints
  )
  const compiled = compileTeamTargets(database, teamId, [
    objective,
    ...constraints.map(({ target }) => target),
  ])
  const used = new Map<string, Record<string, number>>()
  const members = evaluator.members.map(({ teamCharId, characterKey }) => ({
    teamCharId,
    characterKey,
    setExclusion: evaluator.setExclusions[teamCharId] ?? {},
    domains: allArtifactSlotKeys.map((slot) =>
      evaluator.domains[teamCharId][slot].map((art) => {
        if (!used.has(art.id)) {
          const v = artifactInputValues('x', [art])
          const stats: Record<string, number> = {}
          for (const [k, value] of Object.entries(v)) {
            const [, kind, key] = JSON.parse(k)
            if (kind === 'art' && value !== 0) stats[key] = value
          }
          used.set(art.id, stats)
        }
        return art.id
      })
    ),
  }))
  const artifacts = Object.fromEntries(
    [...used].map(([id, stats]) => {
      const art = database.arts.get(id)!
      return [id, { slot: art.slotKey, set: art.setKey, stats }]
    })
  )
  return {
    teamId,
    objective,
    constraints,
    members,
    artifacts,
    compiled,
    initial: evaluator.initial,
  }
}
