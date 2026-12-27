import { bulkCatTotal, isIn, objKeyMap } from '@genshin-optimizer/common/util'
import type {
  ArtifactSlotKey,
  CharacterKey,
} from '@genshin-optimizer/gi/consts'
import {
  allArtifactSlotKeys,
  charKeyToLocCharKey,
} from '@genshin-optimizer/gi/consts'
import {
  type ArtCharDatabase,
  type ArtSetExclusion,
  allArtifactSetExclusionKeys,
  type OptConfig,
} from '@genshin-optimizer/gi/db'
import { setsAllowed } from '@genshin-optimizer/gi/team-solver'
import {
  artifactSetRules,
  createTeamArtifactFilters,
  reachesStatMinimums,
} from '@genshin-optimizer/gi/ui'
import { setKeysByRarities } from '@genshin-optimizer/gi/util'

export type MemberInput = {
  teamCharId: string
  characterKey: CharacterKey
  /** Artifacts that pass the filters. */
  artifacts: number
  /** Slots without any artifact: no team can be built. */
  emptySlots: ArtifactSlotKey[]
  /** How many minimum final stats a build must reach. */
  statMinimums: number
  /** Artifacts whose main stats count as of the team's assumed level. */
  belowAssumedLevel: number
}

/** The members as the team search sees them. */
export function searchMembers(database: ArtCharDatabase, teamId: string) {
  return (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) => {
    const teamChar = loadout && database.teamChars.get(loadout.teamCharId)
    const config: OptConfig | undefined =
      teamChar && database.optConfigs.get(teamChar.optConfigId)
    return loadout && teamChar && config
      ? [
          {
            loadout,
            teamCharId: loadout.teamCharId,
            characterKey: teamChar.key,
            config,
          },
        ]
      : []
  })
}

export const teamFilters = (
  database: ArtCharDatabase,
  teamId: string,
  members: ReturnType<typeof searchMembers>
) =>
  createTeamArtifactFilters(
    members.map(({ characterKey }) => characterKey),
    database.teams.getArtifactFilters(teamId)
  )

/**
 * What the team search takes from the inventory for each member, with the
 * filters of the team and the member's main stats.
 */
export function teamInputSummary(
  database: ArtCharDatabase,
  teamId: string
): MemberInput[] {
  const members = searchMembers(database, teamId)
  const filters = teamFilters(database, teamId, members)
  const artifacts = database.arts.values
  const assumedLevel =
    database.teams.get(teamId)?.teamOptimize?.assumedLevel ?? 0
  return members.map(({ teamCharId, characterKey, config }) => {
    const pool = artifacts.filter(
      (art) => !filters.violations(art, config).length
    )
    const slots = new Set(pool.map(({ slotKey }) => slotKey))
    return {
      teamCharId,
      characterKey,
      artifacts: pool.length,
      emptySlots: allArtifactSlotKeys.filter((slot) => !slots.has(slot)),
      statMinimums: Object.values(config.statFilters)
        .flat()
        .filter(({ disabled }) => !disabled).length,
      belowAssumedLevel: pool.filter(
        ({ level, rarity }) => level < Math.min(assumedLevel, rarity * 4)
      ).length,
    }
  })
}

/** One member's artifacts in the search. */
export function memberPool(
  database: ArtCharDatabase,
  teamId: string,
  teamCharId: string
): Record<string, boolean> {
  const members = searchMembers(database, teamId)
  const member = members.find((m) => m.teamCharId === teamCharId)
  if (!member) return {}
  const filters = teamFilters(database, teamId, members)
  return Object.fromEntries(
    database.arts.values
      .filter((art) => !filters.violations(art, member.config).length)
      .map(({ id }) => [id, true])
  )
}

/**
 * The counts that the editors of the team's filters show: of the artifacts that
 * each filter is about, how many some member may use.
 */
export function teamFilterTotals(database: ArtCharDatabase, teamId: string) {
  const members = searchMembers(database, teamId)
  const filters = teamFilters(database, teamId, members)
  const { levelLow, levelHigh, artExclusion } =
    database.teams.getArtifactFilters(teamId)
  const listed = new Set(artExclusion)
  const own = new Set(
    members.map(({ characterKey }) => charKeyToLocCharKey(characterKey))
  )
  const totals = bulkCatTotal(
    { level: ['in'], equipped: ['in'], excluded: ['in'] },
    (ctMap) => {
      for (const art of database.arts.values) {
        const inPool = members.some(
          ({ config }) => !filters.violations(art, config).length
        )
        const count = (key: 'level' | 'equipped' | 'excluded') => {
          ctMap[key]['in'].total++
          if (inPool) ctMap[key]['in'].current++
        }
        if (art.level >= levelLow && art.level <= levelHigh) count('level')
        if (art.location && !own.has(art.location)) count('equipped')
        if (listed.has(art.id)) count('excluded')
      }
    }
  )
  return objKeyMap(
    ['level', 'equipped', 'excluded'] as const,
    (key) => totals[key]['in'] as string
  )
}

/** The sets the single optimizer's set config counts. */
const setKeys = Object.entries(setKeysByRarities)
  .reverse()
  .flatMap(([, keys]) => keys)
  .filter((key) => !key.includes('Prayers'))

/** The sets a member may use with this many pieces. */
export function allowedSets(exclusion: ArtSetExclusion, pieces: 2 | 4) {
  const keys = setKeys.filter((key) => isIn(allArtifactSetExclusionKeys, key))
  return {
    allowed: keys.filter(
      (key) =>
        isIn(allArtifactSetExclusionKeys, key) &&
        !exclusion[key]?.includes(pieces)
    ),
    total: keys.length,
  }
}

/**
 * Whether a found team still passes the filters, set rules and minimum stats, which may have changed since the search.
 */
export function assignmentAllowed(
  database: ArtCharDatabase,
  teamId: string,
  assignment: Readonly<Record<string, readonly string[]>>,
  assumedLevel = 0
) {
  const members = searchMembers(database, teamId)
  const filters = teamFilters(database, teamId, members)
  const allowed = members.every(({ teamCharId, config }) => {
    const arts = (assignment[teamCharId] ?? []).map((id) =>
      database.arts.get(id)
    )
    return (
      arts.every((art) => art && !filters.violations(art, config).length) &&
      setsAllowed(
        artifactSetRules(config.artSetExclusion),
        arts.map((art) => art!.setKey)
      )
    )
  })
  return (
    allowed && reachesStatMinimums(database, teamId, assignment, assumedLevel)
  )
}
