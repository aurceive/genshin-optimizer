import { objPathValue } from '@genshin-optimizer/common/util'
import type { ArtifactSlotKey } from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  ICachedArtifact,
} from '@genshin-optimizer/gi/db'
import { isArtifactSetCombinationAllowed } from '@genshin-optimizer/gi/solver'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { createTeamArtifactFilters } from './teamArtifactFilters'
import {
  evaluateTeamExpression,
  parseTeamExpression,
  type TeamExpression,
  teamExpressionRefs,
} from './teamExpression'

export type TeamAssignment = Record<string, string[]>
/** A named custom target of one team member. */
export type TeamTarget = { teamCharId: string; customTarget: string }
/**
 * A team-level target: one member's custom target, or an expression over the
 * members' custom targets (see `parseTeamExpression`).
 */
export type TeamTargetSpec = TeamTarget | { expression: string }

export const isMemberTarget = (spec: TeamTargetSpec): spec is TeamTarget =>
  'teamCharId' in spec

/**
 * Resolve a target against the team: its member targets (leaves) and, for an
 * expression, the parsed expression. Throws on unknown members or targets.
 */
export function resolveTeamTargetSpec(
  spec: TeamTargetSpec,
  members: readonly { teamCharId: string; characterKey: string }[]
): { leaves: TeamTarget[]; expression?: TeamExpression } {
  if (isMemberTarget(spec)) return { leaves: [spec] }
  const expression = parseTeamExpression(spec.expression)
  const leaves = teamExpressionRefs(expression).map(({ character, target }) => {
    const member = members.find(
      ({ characterKey }) => characterKey === character
    )
    if (!member) throw new Error(`Unknown team member ${character}`)
    return { teamCharId: member.teamCharId, customTarget: target }
  })
  return { leaves, expression }
}

export function createTeamCandidateEvaluator(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[]
) {
  const team = database.teams.get(teamId)
  if (team?.loadoutData.length !== 4)
    throw new Error('A complete four-member team is required')
  const ids = new Set<string>()
  const characters = new Set<string>()
  const weaponIds = new Set<string>()
  const internalMembers = team.loadoutData.map((loadout, index) => {
    if (!loadout) throw new Error(`Missing team member in slot ${index + 1}`)
    const member = database.teamChars.get(loadout.teamCharId)
    if (!member || !database.chars.get(member.key))
      throw new Error(`Missing character for team member ${loadout.teamCharId}`)
    if (ids.has(loadout.teamCharId))
      throw new Error(`Duplicate team member ${loadout.teamCharId}`)
    if (characters.has(member.key))
      throw new Error(`Duplicate character key ${member.key}`)
    ids.add(loadout.teamCharId)
    characters.add(member.key)
    const config = database.optConfigs.get(member.optConfigId)
    if (!config)
      throw new Error(`Missing optimization settings for ${member.key}`)
    if (loadout.buildType === 'tc')
      throw new Error(`Selected loadout for ${member.key} is not a real build`)
    const weaponId = database.teams.getLoadoutWeaponId(loadout)
    if (!weaponId || !database.weapons.get(weaponId))
      throw new Error(`Missing selected weapon for ${member.key}`)
    if (weaponIds.has(weaponId)) throw new Error(`Duplicate weapon ${weaponId}`)
    weaponIds.add(weaponId)
    return {
      teamCharId: loadout.teamCharId,
      characterKey: member.key,
      member,
      config,
      loadout,
    }
  })

  const specs = [objective, ...constraints.map(({ target }) => target)].map(
    (spec) => resolveTeamTargetSpec(spec, internalMembers)
  )
  const leafKey = ({ teamCharId, customTarget }: TeamTarget) =>
    JSON.stringify([teamCharId, customTarget])
  const uniqueLeaves = new Map(
    specs.flatMap(({ leaves }) => leaves.map((leaf) => [leafKey(leaf), leaf]))
  )
  const targets = [...uniqueLeaves.values()].map((target) => {
    const owner = internalMembers.find(
      ({ teamCharId }) => teamCharId === target.teamCharId
    )
    if (!owner) throw new Error(`Unknown target member ${target.teamCharId}`)
    const indices = owner.member.customMultiTargets.flatMap((custom, index) =>
      custom.name === target.customTarget ? [index] : []
    )
    if (indices.length !== 1)
      throw new Error(
        `Expected exactly one custom target ${target.customTarget} for ${owner.teamCharId}`
      )
    return { ...target, owner, index: indices[0] }
  })
  constraints.forEach(({ minimum }) => {
    if (!Number.isFinite(minimum))
      throw new Error('Non-finite constraint minimum')
  })
  const filters = createTeamArtifactFilters(internalMembers)
  const members = internalMembers.map(({ teamCharId, characterKey }) => ({
    teamCharId,
    characterKey,
  }))
  const domains: Record<
    string,
    Record<ArtifactSlotKey, ICachedArtifact[]>
  > = Object.fromEntries(
    internalMembers.map(({ teamCharId, config }) => [
      teamCharId,
      Object.fromEntries(
        allArtifactSlotKeys.map((slot) => [
          slot,
          database.arts.values.filter(
            (art) =>
              art.slotKey === slot && !filters.violations(art, config).length
          ),
        ])
      ) as Record<ArtifactSlotKey, ICachedArtifact[]>,
    ])
  )
  function check(assignment: TeamAssignment): string[] {
    if (
      !assignment ||
      typeof assignment !== 'object' ||
      Array.isArray(assignment)
    )
      return ['Assignment must be an object']
    const violations: string[] = []
    const assignedIds = Object.keys(assignment)
    for (const id of assignedIds)
      if (!ids.has(id)) violations.push(`Unexpected team member ${id}`)
    const used = new Set(weaponIds)
    for (const { teamCharId, config } of internalMembers) {
      if (!assignedIds.includes(teamCharId)) {
        violations.push(`Missing assignment for ${teamCharId}`)
        continue
      }
      const assigned = assignment[teamCharId]
      if (
        !Array.isArray(assigned) ||
        assigned.length !== allArtifactSlotKeys.length
      ) {
        violations.push(`${teamCharId} must have exactly five artifact slots`)
        continue
      }
      const selected: ICachedArtifact[] = []
      allArtifactSlotKeys.forEach((slot, index) => {
        const id = assigned[index]
        if (typeof id !== 'string' || !id) {
          violations.push(`${teamCharId} ${slot}: missing artifact ID`)
          return
        }
        if (used.has(id))
          violations.push(`${teamCharId} ${slot}: duplicate item ${id}`)
        used.add(id)
        const art = database.arts.get(id)
        if (!art) {
          violations.push(
            `${teamCharId} ${slot}: artifact ${id} does not exist`
          )
          return
        }
        if (art.slotKey !== slot)
          violations.push(
            `${teamCharId} ${slot}: artifact ${id} has slot ${art.slotKey}`
          )
        for (const reason of filters.violations(art, config))
          violations.push(
            `${teamCharId} ${slot}: artifact ${id} violates ${reason} filter`
          )
        selected.push(art)
      })
      if (
        selected.length === allArtifactSlotKeys.length &&
        !isArtifactSetCombinationAllowed(
          selected.map((art) => art.setKey),
          config.artSetExclusion
        )
      )
        violations.push(`${teamCharId}: artifact set settings violated`)
    }
    return violations
  }

  /** `unchecked` skips the feasibility check (to compare formulas on any team). */
  function evaluate(assignment: TeamAssignment, unchecked = false) {
    const violations = unchecked ? [] : check(assignment)
    if (violations.length)
      throw new Error(`Invalid assignment: ${violations.join('; ')}`)
    const override = Object.fromEntries(
      internalMembers.map(({ teamCharId }) => [
        teamCharId,
        { art: assignment[teamCharId].map((id) => database.arts.get(id)!) },
      ])
    )
    const teamDataByMember = new Map<
      string,
      ReturnType<typeof getTeamDataCalc>
    >()
    const leafValues = targets.map(
      ({ teamCharId, customTarget, owner, index }) => {
        if (!teamDataByMember.has(teamCharId))
          teamDataByMember.set(
            teamCharId,
            getTeamDataCalc(
              database,
              teamId,
              database.gender,
              teamCharId,
              0,
              override
            )
          )
        const teamData = teamDataByMember.get(teamCharId)
        if (
          !teamData ||
          internalMembers.some(({ characterKey }) => !teamData[characterKey])
        )
          throw new Error('Calculator omitted a team member')
        const calc = teamData[owner.characterKey]?.target
        const node = calc?.data[0]?.display?.['custom']?.[index]
        if (!calc || !node)
          throw new Error(`Cannot resolve custom target ${customTarget}`)
        const spec = owner.member.customMultiTargets[index]
        const checkTarget = (target: CustomTarget) => {
          const path = target.path.flatMap((step) =>
            step === 'meta' ? [] : step === 'ops' ? ['operands'] : [step]
          )
          const candidate =
            path[0] === 'teamBuff'
              ? path[1] &&
                objPathValue(calc.data[0].teamBuff, path[1].split(':'))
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
        const value = calc.get(node).value
        if (typeof value !== 'number' || !Number.isFinite(value))
          throw new Error(`Non-finite or invalid custom target ${customTarget}`)
        return value
      }
    )
    const leafValue = new Map(
      targets.map((target, i) => [leafKey(target), leafValues[i]])
    )
    const values = specs.map(({ leaves, expression }) =>
      expression
        ? evaluateTeamExpression(expression, (character, customTarget) => {
            const member = internalMembers.find(
              ({ characterKey }) => characterKey === character
            )!
            return leafValue.get(
              leafKey({ teamCharId: member.teamCharId, customTarget })
            )!
          })
        : leafValue.get(leafKey(leaves[0]))!
    )
    if (
      values.some(
        (value) => typeof value !== 'number' || !Number.isFinite(value)
      )
    )
      throw new Error('Team target expression is not a finite number')
    const constraintValues = values.slice(1)
    return {
      objective: values[0],
      constraints: constraintValues,
      feasible: constraintValues.every(
        (value, i) => value >= constraints[i].minimum
      ),
    }
  }
  return {
    members,
    domains,
    setExclusions: Object.fromEntries(
      internalMembers.map(({ teamCharId, config }) => [
        teamCharId,
        config.artSetExclusion,
      ])
    ),
    get initial(): TeamAssignment {
      return Object.fromEntries(
        internalMembers.map(({ teamCharId, loadout }) => {
          const selected = database.teams.getLoadoutArtifactIds(loadout)
          return [
            teamCharId,
            allArtifactSlotKeys.map((slot) => selected[slot] ?? ''),
          ]
        })
      )
    },
    check,
    evaluate,
  }
}
