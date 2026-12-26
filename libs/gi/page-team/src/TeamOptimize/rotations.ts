import type {
  ArtCharDatabase,
  TeamMultiTarget,
  TeamRotation,
} from '@genshin-optimizer/gi/db'
import { ROTATION_OWNER } from '@genshin-optimizer/gi/ui'

/** How expressions refer to a rotation. */
export const rotationRef = (name: string) => `[${ROTATION_OWNER}: ${name}]`

/** `name`, or `name 2` and so on if another team target has it. */
export function uniqueName(name: string, others: readonly TeamMultiTarget[]) {
  let unique = name
  for (let i = 2; others.some((other) => other.name === unique); i++)
    unique = `${name} ${i}`
  return unique
}

/**
 * Puts a rotation in the team in place of one with the same name. A new one also
 * gets a team target: its damage per second, or per rotation if that has no
 * known length.
 */
export function addRotation(
  database: ArtCharDatabase,
  teamId: string,
  rotation: TeamRotation
) {
  const team = database.teams.get(teamId)
  if (!team) return
  const { teamRotations = [], teamTargets = [] } = team
  const { name, time } = rotation
  const known = teamRotations.some((other) => other.name === name)
  database.teams.set(teamId, {
    teamRotations: known
      ? teamRotations.map((other) => (other.name === name ? rotation : other))
      : [...teamRotations, rotation],
    ...(!known && {
      teamTargets: [
        ...teamTargets,
        {
          name: uniqueName(name, teamTargets),
          expression: rotationRef(name) + (time ? ` / ${time}` : ''),
        },
      ],
    }),
  })
}

/** The targets that take the damage of the rotation stay, without a value. */
export function removeRotation(
  database: ArtCharDatabase,
  teamId: string,
  name: string
) {
  database.teams.set(teamId, ({ teamRotations = [] }) => ({
    teamRotations: teamRotations.filter((rotation) => rotation.name !== name),
  }))
}

/** How often anything hits in one rotation. */
export const rotationHits = ({ moments }: TeamRotation) =>
  moments
    .flatMap(({ hits }) => hits)
    .reduce((total, { target }) => total + target.weight, 0)
