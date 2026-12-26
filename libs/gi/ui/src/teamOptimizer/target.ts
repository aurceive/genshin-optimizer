import type { TeamTargetSpec } from '@genshin-optimizer/gi/db'
import {
  parseTeamExpression,
  type TeamExpression,
  teamExpressionRefs,
} from './expression'

/** A named custom target of one team member. */
export type MemberTarget = Extract<TeamTargetSpec, { teamCharId: string }>
/** What targets are made of; a rotation is one of the team, by name. */
export type TeamTarget = MemberTarget | { rotation: string }

type Members = readonly { teamCharId: string; characterKey: string }[]

/** Stands for the character in references to the team's rotations. */
export const ROTATION_OWNER = 'Team'

const isMemberTarget = (spec: TeamTargetSpec): spec is MemberTarget =>
  'teamCharId' in spec

/** What `[character: target]` stands for. Throws on unknown members. */
export function resolveTeamRef(
  character: string,
  target: string,
  members: Members
): TeamTarget {
  if (character === ROTATION_OWNER) return { rotation: target }
  const member = members.find(({ characterKey }) => characterKey === character)
  if (!member) throw new Error(`Unknown team member ${character}`)
  return { teamCharId: member.teamCharId, customTarget: target }
}

/** Equal for the same targets. */
export const teamTargetKey = (target: TeamTarget) =>
  'rotation' in target
    ? JSON.stringify([target.rotation])
    : JSON.stringify([target.teamCharId, target.customTarget])

/**
 * Resolve a target against the team: its member targets and rotations (leaves)
 * and, for an expression, the parsed expression. Throws on unknown members.
 */
export function resolveTeamTargetSpec(
  spec: TeamTargetSpec,
  members: Members
): { leaves: TeamTarget[]; expression?: TeamExpression } {
  if (isMemberTarget(spec)) return { leaves: [spec] }
  const expression = parseTeamExpression(spec.expression)
  const leaves = teamExpressionRefs(expression).map(({ character, target }) =>
    resolveTeamRef(character, target, members)
  )
  return { leaves, expression }
}
