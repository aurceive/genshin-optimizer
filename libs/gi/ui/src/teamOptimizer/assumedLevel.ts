import type { ArtCharDatabase, ICachedArtifact } from '@genshin-optimizer/gi/db'

/**
 * The artifact with the main stat of at least the assumed level, as far as its
 * rarity goes; the substats stay as they are.
 */
export function atAssumedLevel(
  artifact: ICachedArtifact,
  assumedLevel: number
): ICachedArtifact {
  const level = Math.min(assumedLevel, artifact.rarity * 4)
  return level > artifact.level ? { ...artifact, level } : artifact
}

/**
 * Artifacts of every member of an assignment, for the team calculator. Its own
 * level assumption is no use here: it raises only the member it is asked about.
 */
export function artifactOverride(
  database: ArtCharDatabase,
  assignment: Readonly<Record<string, readonly string[]>>,
  assumedLevel = 0
): Record<string, { art: ICachedArtifact[] }> {
  return Object.fromEntries(
    Object.entries(assignment).map(([teamCharId, ids]) => [
      teamCharId,
      {
        art: ids.flatMap((id) => {
          const artifact = database.arts.get(id)
          return artifact ? [atAssumedLevel(artifact, assumedLevel)] : []
        }),
      },
    ])
  )
}

/** The artifacts of the builds that the team uses now, but for TC builds. */
export function currentAssignment(database: ArtCharDatabase, teamId: string) {
  return Object.fromEntries(
    (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) =>
      loadout && loadout.buildType !== 'tc'
        ? [
            [
              loadout.teamCharId,
              Object.values(
                database.teams.getLoadoutArtifactIds(loadout)
              ).flatMap((id) => id ?? []),
            ],
          ]
        : []
    )
  )
}
