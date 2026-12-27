import { objKeyMap } from '@genshin-optimizer/common/util'
import type {
  ArtifactSlotKey,
  CharacterKey,
} from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys, artMaxLevel } from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  artifactSetRules,
  compileUpgradeOffThread,
} from '@genshin-optimizer/gi/ui'
import {
  type RefitInput,
  type RefitResult,
  refitOffThread,
} from '@genshin-optimizer/gi/upopt'
import { toBases } from '../CharacterDisplay/Tabs/TabUpgradeOpt/refitBases'
import {
  UpOptCalculatorV2,
  type UpOptInfo,
} from '../CharacterDisplay/Tabs/TabUpgradeOpt/upOpt'
import { searchMembers, teamFilters } from './inputSummary'
import type { TeamSearchConfig } from './targets'

/** The upgrades for one member, while the others keep their builds. */
export type MemberUpgrades = {
  teamCharId: string
  characterKey: CharacterKey
  calc: UpOptCalculatorV2
  /** The best build without upgrades, and how much it gains, as a fraction. */
  best: RefitResult['best']
  bestGain: number
}

/**
 * What each member may level up and wear, by the filters of the team search.
 * Its level filter is about finished builds, so it does not count here. Members
 * with a theoretical build have no artifacts to replace.
 */
export function memberUpgradeInputs(
  database: ArtCharDatabase,
  teamId: string
): {
  teamCharId: string
  characterKey: CharacterKey
  input: Omit<RefitInput, 'nodes' | 'minima'>
}[] {
  const members = searchMembers(database, teamId)
  const filters = teamFilters(database, teamId, members)
  const builds = members.map(({ loadout }) =>
    loadout.buildType === 'tc'
      ? undefined
      : database.teams.getLoadoutArtifacts(loadout)
  )
  return members.flatMap(({ teamCharId, characterKey, config }, i) => {
    const current = builds[i]
    if (!current) return []
    const taken = new Set(
      builds.flatMap((build, j) =>
        build && i !== j ? Object.values(build).map((art) => art?.id) : []
      )
    )
    const usable = database.arts.values.filter(
      (art) =>
        !taken.has(art.id) &&
        filters.violations(art, config).every((reason) => reason === 'level')
    )
    const finished = (art: (typeof usable)[number]) =>
      art.level >= artMaxLevel[art.rarity]
    return [
      {
        teamCharId,
        characterKey,
        input: {
          current,
          pool: usable.filter(finished),
          // the calculator knows the odds of 5-star artifacts only
          upgrades: usable
            .filter((art) => art.rarity === 5 && !finished(art))
            .map((art) => ({ art })),
          rules: artifactSetRules(config.artSetExclusion),
        },
      },
    ]
  })
}

/** Everything of the team that the upgrades depend on, to see if it changed. */
export function teamUpgradesKey(
  database: ArtCharDatabase,
  teamId: string,
  config: TeamSearchConfig | undefined
) {
  return JSON.stringify([
    config && [config.objective, config.constraints],
    database.teams.getArtifactFilters(teamId),
    searchMembers(database, teamId).map(({ loadout, config }) => [
      loadout.teamCharId,
      loadout.buildType,
      database.teams.getLoadoutArtifactIds(loadout),
      database.teams.getLoadoutWeaponId(loadout),
      config.mainStatKeys,
      config.artSetExclusion,
      config.statFilters,
    ]),
  ])
}

/** Artifacts to craft are not looked at. */
const noDefinition = {
  enabled: false,
  setSlotMainStatKeys: objKeyMap(allArtifactSlotKeys, () => ({
    setKeys: [],
    mainStats: [],
  })),
  substats: [],
}

type Handlers = {
  /** From 0 to 1, over all members. */
  onProgress: (done: number) => void
  /** Once all members are done; those that failed are left out. */
  onDone: (members: MemberUpgrades[]) => void
  onError: (characterKey: CharacterKey, message: string) => void
}

/**
 * The upgrades for all members at once, in a worker for each. The returned
 * function stops them.
 */
export function findTeamUpgrades(
  database: ArtCharDatabase,
  teamId: string,
  { objective, constraints }: TeamSearchConfig,
  { onProgress, onDone, onError }: Handlers,
  { compile = compileUpgradeOffThread, refit = refitOffThread } = {}
): () => void {
  const members = memberUpgradeInputs(database, teamId)
  const found = members.map((): MemberUpgrades | undefined => undefined)
  const progress = members.map(() => 0)
  const stops = members.map(() => () => {})
  let left = members.length
  const report = (i: number, done: number) => {
    progress[i] = done
    onProgress(progress.reduce((a, b) => a + b, 0) / progress.length)
  }
  const finish = (i: number) => {
    report(i, 1)
    if (!--left) onDone(found.flatMap((member) => member ?? []))
  }
  members.forEach(({ teamCharId, characterKey, input }, i) => {
    const fail = (message: string) => {
      onError(characterKey, message)
      finish(i)
    }
    stops[i] = compile(database, teamId, teamCharId, objective, {
      constraints,
      onError: fail,
      onDone: (target) => {
        const refitInput = { ...input, ...target }
        stops[i] = refit(refitInput, {
          onProgress: (done, total) => report(i, done / total),
          onError: fail,
          onDone: (result) => {
            try {
              found[i] = {
                teamCharId,
                characterKey,
                calc: new UpOptCalculatorV2(
                  target.nodes,
                  [Number.NEGATIVE_INFINITY, ...target.minima],
                  input.current as UpOptCalculatorV2['build'],
                  refitInput.upgrades.map(({ art }) => art),
                  { enabled: false, minTotal: 2 },
                  noDefinition,
                  toBases(database, refitInput, result)
                ),
                best: result.best,
                bestGain:
                  result.current > 0 ? result.value / result.current - 1 : 0,
              }
            } catch (error) {
              fail(error instanceof Error ? error.message : String(error))
              return
            }
            finish(i)
          },
        })
      },
    })
  })
  if (!members.length) onDone([])
  return () => {
    for (const stop of stops) stop()
  }
}

export type TeamUpgrade = {
  member: MemberUpgrades
  /** The upgrade's index in the member's calculator. */
  ix: number
}
export type TeamUpgradeFilter = {
  /** Without any, all are shown. */
  teamCharIds: readonly string[]
  slotKeys: readonly ArtifactSlotKey[]
}

type ListedMember = { member: MemberUpgrades; next: number }

/**
 * The upgrades of all members, the most promising first. An artifact is listed
 * once, for the member that gains most from it.
 *
 * The calculators refine their upgrades only as far as they are looked at, so
 * the list is merged as far as it is asked for.
 */
export class TeamUpgradeList {
  /** Artifacts of each slot, also of those that the filter leaves out. */
  readonly slotTotals: Record<ArtifactSlotKey, number>
  readonly total: number
  private readonly slotKeys: readonly ArtifactSlotKey[]
  private readonly members: ListedMember[]
  private readonly items: TeamUpgrade[] = []
  private readonly listed = new Set<string>()

  constructor(
    members: readonly MemberUpgrades[],
    private readonly slotOf: (
      artifactId: string
    ) => ArtifactSlotKey | undefined,
    { teamCharIds, slotKeys }: TeamUpgradeFilter
  ) {
    this.slotKeys = slotKeys.length ? slotKeys : allArtifactSlotKeys
    this.members = members
      .filter(
        ({ teamCharId }) =>
          !teamCharIds.length || teamCharIds.includes(teamCharId)
      )
      .map((member) => ({ member, next: 0 }))
    const ids = new Set(
      this.members.flatMap(({ member }) =>
        member.calc.candidates.map(({ info }) => artifactOf(info))
      )
    )
    const slots = [...ids].map((id) => id && slotOf(id))
    this.slotTotals = objKeyMap(
      allArtifactSlotKeys,
      (slotKey) => slots.filter((slot) => slot === slotKey).length
    )
    this.total = this.slotKeys.reduce(
      (total, slotKey) => total + this.slotTotals[slotKey],
      0
    )
  }

  /** The upgrades from `start` up to `end`. */
  slice(start: number, end: number): TeamUpgrade[] {
    while (this.items.length < end) {
      let top: ListedMember | undefined
      let topGain = Number.NEGATIVE_INFINITY
      for (const from of this.members) {
        if (!this.skipToNext(from)) continue
        const gain = relativeGain(from.member, from.next)
        if (!top || gain > topGain) {
          top = from
          topGain = gain
        }
      }
      if (!top) break
      const { member, next } = top
      const id = artifactOf(member.calc.candidates[next].info)
      if (id) this.listed.add(id)
      this.items.push({ member, ix: next })
      top.next++
    }
    return this.items.slice(start, end)
  }

  /** Whether the member has another upgrade to list, which is then the next. */
  private skipToNext(from: ListedMember): boolean {
    const { calc } = from.member
    for (; from.next < calc.candidates.length; from.next++) {
      // the order is final only up to there
      if (from.next >= calc.fixedIx) calc.calcSlowToIndex(from.next + 1)
      const id = artifactOf(calc.candidates[from.next].info)
      const slotKey = id && !this.listed.has(id) && this.slotOf(id)
      if (slotKey && this.slotKeys.includes(slotKey)) return true
    }
    return false
  }
}

const artifactOf = (info: UpOptInfo) =>
  info.type === 'definition' ? undefined : info.artifactId

/** The members may start from different values, so the gain is a fraction. */
function relativeGain({ calc }: MemberUpgrades, ix: number) {
  const { p, upAvg } = calc.candidates[ix].result
  return (p * upAvg) / (Math.abs(calc.obj.threshold[0]) || 1)
}
