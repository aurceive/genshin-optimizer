import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  TeamOptimizeSettings,
  TeamOptResult,
  TeamTargetRef,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'

/** What one search is run with, as saved with it. */
export type TeamSearchConfig = TeamOptResult['config']

export const emptySettings: TeamOptimizeSettings = { constraints: [] }

export const targetKey = (ref: TeamTargetRef) =>
  'teamTarget' in ref
    ? JSON.stringify(['team', ref.teamTarget])
    : JSON.stringify(['member', ref.character, ref.target])

/** Members of the team with their custom targets. */
function members(database: ArtCharDatabase, teamId: string) {
  return (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) => {
    const teamChar = loadout && database.teamChars.get(loadout.teamCharId)
    return loadout && teamChar
      ? [{ teamCharId: loadout.teamCharId, teamChar }]
      : []
  })
}

/** Everything that can be searched for: the team's targets, then members'. */
export function targetGroups(
  database: ArtCharDatabase,
  teamId: string
): { character?: CharacterKey; targets: TeamTargetRef[] }[] {
  const unique = (refs: TeamTargetRef[]) => [
    ...new Map(refs.map((ref) => [targetKey(ref), ref])).values(),
  ]
  return [
    {
      targets: unique(
        (database.teams.get(teamId)?.teamTargets ?? []).map(({ name }) => ({
          teamTarget: name,
        }))
      ),
    },
    ...members(database, teamId).map(({ teamChar }) => ({
      character: teamChar.key,
      targets: unique(
        teamChar.customMultiTargets.map(({ name }) => ({
          character: teamChar.key,
          target: name,
        }))
      ),
    })),
  ].filter(({ targets }) => targets.length)
}

/** The search's form of a named target; undefined if it no longer exists. */
export function targetSpec(
  database: ArtCharDatabase,
  teamId: string,
  ref: TeamTargetRef
): TeamTargetSpec | undefined {
  if ('teamTarget' in ref) {
    const target = database.teams
      .get(teamId)
      ?.teamTargets?.find(({ name }) => name === ref.teamTarget)
    return target && { expression: target.expression }
  }
  const member = members(database, teamId).find(
    ({ teamChar }) =>
      teamChar.key === ref.character &&
      teamChar.customMultiTargets.some(({ name }) => name === ref.target)
  )
  return member && { teamCharId: member.teamCharId, customTarget: ref.target }
}

/** The named target of a saved search's target, if the team still has it. */
export function targetRef(
  database: ArtCharDatabase,
  teamId: string,
  spec: TeamTargetSpec
): TeamTargetRef | undefined {
  if ('expression' in spec) {
    const target = database.teams
      .get(teamId)
      ?.teamTargets?.find(({ expression }) => expression === spec.expression)
    return target && { teamTarget: target.name }
  }
  const member = members(database, teamId).find(
    ({ teamCharId }) => teamCharId === spec.teamCharId
  )
  return member?.teamChar.customMultiTargets.some(
    ({ name }) => name === spec.customTarget
  )
    ? { character: member.teamChar.key, target: spec.customTarget }
    : undefined
}

/** The search inputs, or undefined while the settings are incomplete. */
export function searchConfig(
  database: ArtCharDatabase,
  teamId: string,
  settings: TeamOptimizeSettings
): TeamSearchConfig | undefined {
  const objective =
    settings.objective && targetSpec(database, teamId, settings.objective)
  if (!objective) return undefined
  const constraints: TeamSearchConfig['constraints'] = []
  for (const { target, minimum } of settings.constraints) {
    const spec = target && targetSpec(database, teamId, target)
    if (!spec) return undefined
    constraints.push({ target: spec, minimum: minimum ?? 0 })
  }
  const { assumedLevel } = settings
  const plot = settings.plot && targetSpec(database, teamId, settings.plot)
  if (settings.plot && !plot) return undefined
  return {
    objective,
    constraints,
    ...(assumedLevel && { assumedLevel }),
    ...(plot && { plot }),
  }
}

/**
 * The form of a saved search; undefined if the team no longer has one of its
 * targets.
 */
export function settingsFromConfig(
  database: ArtCharDatabase,
  teamId: string,
  config: TeamSearchConfig
): TeamOptimizeSettings | undefined {
  const objective = targetRef(database, teamId, config.objective)
  const constraints = config.constraints.map(({ target, minimum }) => ({
    target: targetRef(database, teamId, target),
    minimum,
  }))
  if (!objective || constraints.some(({ target }) => !target)) return undefined
  const { assumedLevel } = config
  const plot = config.plot && targetRef(database, teamId, config.plot)
  if (config.plot && !plot) return undefined
  return {
    objective,
    constraints,
    ...(assumedLevel && { assumedLevel }),
    ...(plot && { plot }),
  }
}

/** Keeps the selection on a team target that was renamed. */
export function renameTeamTarget(
  settings: TeamOptimizeSettings,
  from: string,
  to: string
): TeamOptimizeSettings {
  const rename = (ref: TeamTargetRef | undefined) =>
    ref && 'teamTarget' in ref && ref.teamTarget === from
      ? { teamTarget: to }
      : ref
  const objective = rename(settings.objective)
  const plot = rename(settings.plot)
  return {
    ...settings,
    ...(objective && { objective }),
    ...(plot && { plot }),
    constraints: settings.constraints.map(({ target, ...row }) => {
      const renamed = rename(target)
      return { ...row, ...(renamed && { target: renamed }) }
    }),
  }
}
