import type { ArtifactSlotKey } from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  ICachedArtifact,
  TeamConstraint,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import { setsAllowed } from '@genshin-optimizer/gi/team-solver'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { createTeamArtifactFilters } from './artifactFilters'
import { artifactOverride } from './assumedLevel'
import { evaluateTeamExpression } from './expression'
import {
  checkRotation,
  evaluateRotation,
  findRotation,
  memberDataReader,
} from './rotation'
import { artifactSetRules } from './setRules'
import { hasStatMinimums, memberStatMinimums } from './statMinimums'
import {
  type MemberTarget,
  resolveTeamRef,
  resolveTeamTargetSpec,
  teamTargetKey,
} from './target'
import { customTargetNode } from './targetNode'

/** Artifact IDs of each member (by teamCharId), in slot order. */
export type TeamAssignment = Record<string, string[]>

/**
 * The team and its inventory as the search sees them, and the values of any
 * assignment of artifacts by the standard calculator.
 */
export function createTeamEvaluator(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: readonly TeamConstraint[],
  assumedLevel = 0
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
  const uniqueLeaves = new Map(
    specs.flatMap(({ leaves }) =>
      leaves.map((leaf) => [teamTargetKey(leaf), leaf])
    )
  )
  const leaves = [...uniqueLeaves.values()]
  const rotations = leaves.flatMap((leaf) =>
    'rotation' in leaf ? [findRotation(database, teamId, leaf.rotation)] : []
  )
  const memberTargets = leaves.filter(
    (leaf): leaf is MemberTarget => !('rotation' in leaf)
  )
  const targets = memberTargets.map((target) => {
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
  for (const { minimum } of constraints)
    if (!Number.isFinite(minimum))
      throw new Error('Non-finite constraint minimum')
  const filters = createTeamArtifactFilters(
    internalMembers.map(({ characterKey }) => characterKey),
    database.teams.getArtifactFilters(teamId)
  )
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
        !setsAllowed(
          artifactSetRules(config.artSetExclusion),
          selected.map((art) => art.setKey)
        )
      )
        violations.push(`${teamCharId}: artifact set settings violated`)
    }
    return violations
  }

  /**
   * The values of the objective, of the constrained targets, and of the stats
   * that the members' settings give minimums for (see `compileTeamTargets`).
   * `unchecked` skips the feasibility check (to compare formulas on any team).
   */
  function evaluate(assignment: TeamAssignment, unchecked = false) {
    const violations = unchecked ? [] : check(assignment)
    if (violations.length)
      throw new Error(`Invalid assignment: ${violations.join('; ')}`)
    const override = artifactOverride(database, assignment, assumedLevel)
    const teamDataByMember = new Map<
      string,
      NonNullable<ReturnType<typeof getTeamDataCalc>>
    >()
    function dataOf(teamCharId: string) {
      let teamData = teamDataByMember.get(teamCharId)
      if (teamData) return teamData
      teamData = getTeamDataCalc(
        database,
        teamId,
        database.gender,
        teamCharId,
        0,
        override
      )
      if (
        !teamData ||
        internalMembers.some(({ characterKey }) => !teamData![characterKey])
      )
        throw new Error('Calculator omitted a team member')
      teamDataByMember.set(teamCharId, teamData)
      return teamData
    }
    const leafValues = targets.map(
      ({ teamCharId, customTarget, owner, index }) => {
        const calc = dataOf(teamCharId)[owner.characterKey]!.target
        const node = calc.data[0]?.display?.['custom']?.[index]
        if (!node)
          throw new Error(`Cannot resolve custom target ${customTarget}`)
        const value = calc.get(node).value
        if (typeof value !== 'number' || !Number.isFinite(value))
          throw new Error(`Non-finite or invalid custom target ${customTarget}`)
        return value
      }
    )
    const leafValue = new Map(
      targets.map((target, i) => [teamTargetKey(target), leafValues[i]])
    )
    for (const { name } of rotations)
      leafValue.set(
        teamTargetKey({ rotation: name }),
        evaluateRotation(database, teamId, name, assignment, assumedLevel)
      )
    const values = specs.map(({ leaves, expression }) =>
      expression
        ? evaluateTeamExpression(
            expression,
            (character, customTarget) =>
              leafValue.get(
                teamTargetKey(
                  resolveTeamRef(character, customTarget, internalMembers)
                )
              )!
          )
        : leafValue.get(teamTargetKey(leaves[0]))!
    )
    if (
      values.some(
        (value) => typeof value !== 'number' || !Number.isFinite(value)
      )
    )
      throw new Error('Team target expression is not a finite number')
    const [value, ...constraintValues] = values
    const stats = internalMembers.flatMap(
      ({ teamCharId, characterKey, config }) => {
        if (!hasStatMinimums(config)) return []
        const teamData = dataOf(teamCharId)
        const calc = teamData[characterKey]!.target
        return memberStatMinimums(database, teamCharId, teamData).map(
          ({ value }) => calc.get(value).value
        )
      }
    )
    return { objective: value, constraints: constraintValues, stats }
  }
  /**
   * Throws if a target reads a formula that its character does not have: the
   * calculator would take it for zero.
   */
  function checkTargets() {
    const dataOf = memberDataReader(database, teamId)
    for (const rotation of rotations) checkRotation(rotation, dataOf)
    for (const { owner, index } of targets) {
      const data = dataOf(owner.characterKey)
      const check = ({ path }: CustomTarget) => {
        if (!customTargetNode(data, path))
          throw new Error(`Unresolved custom target path ${path.join('.')}`)
      }
      const spec = owner.member.customMultiTargets[index]
      if (!spec.expression) spec.targets.forEach(check)
      else
        for (const unit of [
          ...spec.expression,
          ...(spec.functions ?? []).flatMap((fn) => fn.expression),
        ])
          if (unit.type === 'target') check(unit.target)
    }
  }

  return {
    members,
    domains,
    setRules: Object.fromEntries(
      internalMembers.map(({ teamCharId, config }) => [
        teamCharId,
        artifactSetRules(config.artSetExclusion),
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
    checkTargets,
    evaluate,
  }
}
