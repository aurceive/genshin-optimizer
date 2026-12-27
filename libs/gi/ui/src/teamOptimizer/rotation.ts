import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  RotationBuffState,
  RotationMoment,
  TeamRotation,
} from '@genshin-optimizer/gi/db'
import { UIData } from '@genshin-optimizer/gi/uidata'
import type { Data, NumNode, StrNode } from '@genshin-optimizer/gi/wr'
import { constant } from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc, type TeamSituation } from '../hooks/useTeamData'
import { artifactOverride } from './assumedLevel'
import { customTargetNode } from './targetNode'

type Override = Parameters<typeof getTeamDataCalc>[5]

export function findRotation(
  database: ArtCharDatabase,
  teamId: string,
  name: string
): TeamRotation {
  const rotation = database.teams
    .get(teamId)
    ?.teamRotations?.find((rotation) => rotation.name === name)
  if (!rotation) throw new Error(`Unknown rotation ${name}`)
  return rotation
}

/** The conditionals that a member reads, by sheet and name. */
type Conditionals = Record<string, Record<string, StrNode>>

/** Those of a member with the buffs of a moment; an empty state is off. */
function conditionalsAt(
  own: Conditionals,
  member: string,
  states: readonly RotationBuffState[]
): Conditionals {
  const result = { ...own }
  for (const {
    owner,
    path: [sheet, name],
    value,
  } of states) {
    if (owner !== member && owner !== 'team') continue
    const { [name]: _, ...others } = result[sheet] ?? {}
    result[sheet] = value ? { ...others, [name]: constant(value) } : others
  }
  return result
}

/**
 * Goes through the damage of a rotation in parts that add up to it: what one
 * member deals at one moment. `visit` gets the formula and the data to calculate
 * it in, which are only valid during the call: a rotation can have hundreds of
 * moments, so the formulas of the team are put together once for each character
 * on the field, and only the conditionals in them change from moment to moment.
 */
export function visitRotation(
  database: ArtCharDatabase,
  teamId: string,
  rotation: TeamRotation,
  override: Override,
  visit: (node: NumNode, data: Data, calc: UIData) => void
) {
  const members = (database.teams.get(teamId)?.loadoutData ?? []).flatMap(
    (loadout) => database.teamChars.get(loadout?.teamCharId)?.key ?? []
  )
  const byOnField = new Map<CharacterKey | undefined, RotationMoment[]>()
  for (const moment of rotation.moments) {
    const onField = members.find((key) => key === moment.onField)
    const same = byOnField.get(onField)
    if (same) same.push(moment)
    else byOnField.set(onField, [moment])
  }
  for (const [onField, moments] of byOnField) {
    // one custom target for each moment that a member has hits in
    const targets: TeamSituation['targets'] = {}
    const hitters = moments.map(({ hits }) => {
      const own = new Map<CharacterKey, CustomTarget[]>()
      for (const { character, target } of hits)
        own.set(character, [...(own.get(character) ?? []), target])
      return [...own].map(([character, hits]) => {
        const all = (targets[character] ??= [])
        all.push({ name: 'rotation', description: undefined, targets: hits })
        return { character, index: all.length - 1 }
      })
    })
    const teamData = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      '',
      0,
      override,
      { onField, targets }
    )
    const dataOf = Object.entries(teamData ?? {}).map(
      ([character, { target }]) => {
        const [data, common] = target.data
        const own = (data as { conditional?: Conditionals }).conditional ?? {}
        return { character, data, common, own }
      }
    )
    moments.forEach(({ buffs }, i) => {
      const states = buffs.map((index) => rotation.buffs[index])
      // the formulas of each member read those of the others, by these objects
      for (const { character, data, own } of dataOf)
        Object.assign(data, {
          conditional: conditionalsAt(own, character, states),
        })
      for (const { character, index } of hitters[i]) {
        const found = dataOf.find((member) => member.character === character)
        if (!found) throw new Error(`Unknown team member ${character}`)
        const { data, common } = found
        visit(
          data.display!['custom']![index] as NumNode,
          data,
          // remembers what it calculates, so there is one for every moment
          new UIData(common, undefined).child(data)
        )
      }
    })
  }
}

/** Reads the data of the members, each with everything a target can name. */
export function memberDataReader(database: ArtCharDatabase, teamId: string) {
  const known = new Map<CharacterKey, Data | undefined>()
  return (character: CharacterKey): Data | undefined => {
    if (!known.has(character)) {
      const loadout = database.teams
        .get(teamId)
        ?.loadoutData.find(
          (loadout) =>
            loadout &&
            database.teamChars.get(loadout.teamCharId)?.key === character
        )
      known.set(
        character,
        loadout &&
          getTeamDataCalc(
            database,
            teamId,
            database.gender,
            loadout.teamCharId
          )?.[character]?.target.data[0]
      )
    }
    return known.get(character)
  }
}

/** Throws if a hit reads a formula that its character does not have. */
export function checkRotation(
  rotation: TeamRotation,
  dataOf: (character: CharacterKey) => Data | undefined
) {
  for (const { hits } of rotation.moments)
    for (const { character, target } of hits) {
      const data = dataOf(character)
      if (!data) throw new Error(`Unknown team member ${character}`)
      if (!customTargetNode(data, target.path))
        throw new Error(
          `Unresolved path ${target.path.join('.')} of ${character} in ${rotation.name}`
        )
    }
}

/**
 * Results by everything they depend on: they take long, and the page asks for
 * the same ones with every change of an expression.
 */
const known = new Map<string, number>()
const MAX_KNOWN = 50

/**
 * The damage of a rotation with these artifacts, by the standard calculator.
 * Main stats count as of the assumed level at least.
 */
export function evaluateRotation(
  database: ArtCharDatabase,
  teamId: string,
  name: string,
  assignment: Readonly<Record<string, readonly string[]>>,
  assumedLevel = 0
): number {
  const rotation = findRotation(database, teamId, name)
  const override = artifactOverride(database, assignment, assumedLevel)
  const { loadoutData, conditional, enemyOverride } =
    database.teams.get(teamId)!
  const key = JSON.stringify([
    rotation,
    override,
    conditional,
    enemyOverride,
    database.gender,
    loadoutData.map((loadout) => {
      const member = loadout && database.teamChars.get(loadout.teamCharId)
      if (!loadout || !member) return null
      const { customMultiTargets: _, ...settings } = member
      return [
        loadout.teamCharId,
        settings,
        database.chars.get(member.key),
        database.teams.getLoadoutWeapon(loadout),
        loadout.buildType === 'tc' && database.buildTcs.get(loadout.buildTcId),
      ]
    }),
  ])
  let value = known.get(key)
  if (value === undefined) {
    let total = 0
    visitRotation(database, teamId, rotation, override, (node, _, calc) => {
      total += calc.get(node).value
    })
    value = total
  }
  // the latest ones stay
  known.delete(key)
  known.set(key, value)
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value!)
  return value
}
