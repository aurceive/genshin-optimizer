import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  RotationMoment,
  TeamRotation,
} from '@genshin-optimizer/gi/db'
import type { UIData } from '@genshin-optimizer/gi/uidata'
import type { Data, NumNode } from '@genshin-optimizer/gi/wr'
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

function situationOf(
  { buffs }: TeamRotation,
  moment: RotationMoment
): TeamSituation {
  const targets: Partial<Record<CharacterKey, CustomTarget[]>> = {}
  for (const { character, target } of moment.hits)
    (targets[character] ??= []).push(target)
  return {
    onField: moment.onField,
    conditionals: moment.buffs.map((i) => buffs[i]),
    targets: Object.fromEntries(
      Object.entries(targets).map(([character, targets]) => [
        character,
        [{ name: 'rotation', description: undefined, targets }],
      ])
    ),
  }
}

/**
 * The damage of a rotation in parts that add up to it: what one member deals
 * at one moment, with the data the formula is to be calculated in.
 */
export function rotationParts(
  database: ArtCharDatabase,
  teamId: string,
  rotation: TeamRotation,
  override?: Override
): { node: NumNode; calc: UIData }[] {
  const members = (database.teams.get(teamId)?.loadoutData ?? []).flatMap(
    (loadout) => database.teamChars.get(loadout?.teamCharId)?.key ?? []
  )
  return rotation.moments.flatMap((moment) => {
    const situation = situationOf(rotation, moment)
    if (!members.includes(situation.onField!)) delete situation.onField
    const teamData = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      '',
      0,
      override,
      situation
    )
    return Object.keys(situation.targets).map((character) => {
      const calc = teamData?.[character as CharacterKey]?.target
      if (!calc) throw new Error(`Unknown team member ${character}`)
      return {
        node: calc.data[0].display!['custom']![0] as NumNode,
        calc,
      }
    })
  })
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
  if (value === undefined)
    value = rotationParts(database, teamId, rotation, override).reduce(
      (total, { node, calc }) => total + calc.get(node).value,
      0
    )
  // the latest ones stay
  known.delete(key)
  known.set(key, value)
  if (known.size > MAX_KNOWN) known.delete(known.keys().next().value!)
  return value
}
