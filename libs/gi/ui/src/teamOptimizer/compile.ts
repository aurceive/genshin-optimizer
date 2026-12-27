import { notEmpty } from '@genshin-optimizer/common/util'
import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import {
  allArtifactSetKeys,
  allMainStatKeys,
  allSubstatKeys,
} from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  ICachedArtifact,
  TeamConstraint,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import type { Data, NumNode, OptNode } from '@genshin-optimizer/gi/wr'
import {
  dataObjForArtifact,
  dynRead,
  optimize,
  sum,
} from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { teamExpressionNode } from './expression'
import { findRotation, visitRotation } from './rotation'
import { hasStatMinimums, memberStatMinimums } from './statMinimums'
import {
  resolveTeamRef,
  resolveTeamTargetSpec,
  type TeamTarget,
  teamTargetKey,
} from './target'

const statKeys = [...new Set([...allMainStatKeys, ...allSubstatKeys])]

/** The input that sums up a stat, or counts a set, over a member's build. */
export function artifactInputKey(
  teamCharId: string,
  kind: 'art' | 'artSet',
  key: string
): string {
  return JSON.stringify([teamCharId, kind, key])
}

/** What an artifact adds to the inputs of a member, by their keys. */
export function artifactInputs(
  teamCharId: string,
  artifact: ICachedArtifact,
  assumedLevel = 0
): [key: string, value: number][] {
  const { art, artSet } = dataObjForArtifact(artifact, assumedLevel)
  return (['art', 'artSet'] as const).flatMap((kind) =>
    Object.entries((kind === 'art' ? art : artSet) ?? {}).flatMap(
      ([key, node]): [string, number][] => {
        // artifact data also holds things that no build sums up
        if (kind === 'art' && !statKeys.includes(key as never)) return []
        if (
          !node ||
          !('operation' in node) ||
          node.operation !== 'const' ||
          typeof node.value !== 'number'
        )
          throw new Error(`Unexpected artifact contribution ${kind}.${key}`)
        return [[artifactInputKey(teamCharId, kind, key), node.value]]
      }
    )
  )
}

/** `minima[i]` is the least allowed value of `nodes[i + 1]`. */
export type UpgradeTarget = { nodes: OptNode[]; minima: number[] }

/**
 * A team target for the artifact upgrades of one member, while the others keep
 * their builds: the target, then the constrained targets and the stats that
 * have a minimum.
 */
export function compileUpgradeTarget(
  database: ArtCharDatabase,
  teamId: string,
  teamCharId: string,
  target: TeamTargetSpec,
  constraints: readonly TeamConstraint[] = []
): UpgradeTarget {
  const { targets, stats } = compileTeamTargets(
    database,
    teamId,
    [target, ...constraints.map(({ target }) => target)],
    teamCharId
  )
  return {
    nodes: [...targets, ...stats.map(({ value }) => value)],
    minima: [...constraints, ...stats].map(({ minimum }) => minimum),
  }
}

/**
 * Fold team targets until they read nothing but sums over each member's
 * artifacts, by `artifactInputKey`: with symbolic artifacts in place of the real
 * ones, the calculator's own formulas go through `optimize`, as they do in the
 * single optimizer. `stats` are the minimum stats of the members, which follow
 * from their own settings.
 *
 * With `only`, the other members keep their current builds, the targets read
 * the artifacts of that member by the plain keys of stats and sets, and `stats`
 * are of that member.
 */
export function compileTeamTargets(
  database: ArtCharDatabase,
  teamId: string,
  targets: readonly TeamTargetSpec[],
  only?: string
): { targets: OptNode[]; stats: { value: OptNode; minimum: number }[] } {
  const team = database.teams.get(teamId)
  if (!team) throw new Error('Missing team')
  const override: Record<string, { art: Data }> = {}
  for (const loadout of team.loadoutData) {
    if (!loadout) {
      if (only) continue
      throw new Error('Incomplete team')
    }
    const id = loadout.teamCharId
    if (only && id !== only) continue
    const inputKey = (kind: 'art' | 'artSet', key: string) =>
      only ? key : artifactInputKey(id, kind, key)
    const art: Record<string, NumNode> = {}
    const artSet: Record<string, NumNode> = {}
    // every stat key an artifact can contribute (see artifactInputs)
    for (const key of statKeys) art[key] = dynRead(inputKey('art', key))
    for (const key of allArtifactSetKeys)
      artSet[key] = dynRead(inputKey('artSet', key))
    override[id] = { art: { art, artSet } as unknown as Data }
  }
  const members = team.loadoutData.filter(notEmpty).map(({ teamCharId }) => ({
    teamCharId,
    characterKey: database.teamChars.get(teamCharId)!.key as string,
  }))
  const leafNodes = new Map<string, OptNode>()
  const leafNode = (target: TeamTarget): OptNode => {
    const key = teamTargetKey(target)
    if (!leafNodes.has(key))
      leafNodes.set(
        key,
        'rotation' in target
          ? compileRotation(target.rotation)
          : compileMemberTarget(target.teamCharId, target.customTarget)
      )
    return leafNodes.get(key)!
  }
  const nodes = targets.map((spec) => {
    const { leaves, expression } = resolveTeamTargetSpec(spec, members)
    if (!expression) return leafNode(leaves[0])
    const node = teamExpressionNode(expression, (character, customTarget) =>
      leafNode(resolveTeamRef(character, customTarget, members))
    )
    const [opt] = optimize([node], {}, ({ path: [p] }) => p !== 'dyn')
    return opt
  })
  const stats = members.flatMap(({ teamCharId, characterKey }) => {
    if (only && teamCharId !== only) return []
    const { optConfigId } = database.teamChars.get(teamCharId)!
    const config = database.optConfigs.get(optConfigId)
    if (!config || !hasStatMinimums(config)) return []
    const teamData = dataOf(teamCharId)
    const { data } = teamData[characterKey as CharacterKey]!.target
    return memberStatMinimums(database, teamCharId, teamData).map(
      ({ value, minimum }) => ({ value: fold(value, data[0]), minimum })
    )
  })
  function dataOf(teamCharId: string) {
    return getTeamDataCalc(
      database,
      teamId,
      database.gender,
      teamCharId,
      0,
      override
    )!
  }
  function fold(node: NumNode, data: Data) {
    const [opt] = optimize([node], data, ({ path: [p] }) => p !== 'dyn')
    return opt
  }
  function compileRotation(name: string): OptNode {
    const rotation = findRotation(database, teamId, name)
    const parts: OptNode[] = []
    visitRotation(database, teamId, rotation, override, (node, data) =>
      parts.push(fold(node, data))
    )
    return sum(...parts)
  }
  function compileMemberTarget(teamCharId: string, customTarget: string) {
    const member = database.teamChars.get(teamCharId)!
    const index = member.customMultiTargets.findIndex(
      (t) => t.name === customTarget
    )
    if (index < 0)
      throw new Error(`Unknown custom target ${customTarget} of ${member.key}`)
    const { data } = dataOf(teamCharId)[member.key]!.target
    return fold(data[0].display!['custom']![index] as NumNode, data[0])
  }
  return { targets: nodes, stats }
}
