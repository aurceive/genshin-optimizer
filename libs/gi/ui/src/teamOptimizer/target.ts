import type { TeamTargetSpec } from '@genshin-optimizer/gi/db'
import {
  parseTeamExpression,
  type TeamExpression,
  teamExpressionRefs,
} from './expression'

/** A named custom target of one team member. */
export type TeamTarget = Extract<TeamTargetSpec, { teamCharId: string }>

const isMemberTarget = (spec: TeamTargetSpec): spec is TeamTarget =>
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
