import type {
  ArtifactSetKey,
  CharacterKey,
  WeaponKey,
} from '@genshin-optimizer/gi/consts'
import { allWeaponKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  RotationBuffState,
  RotationMoment,
  TeamRotation,
} from '@genshin-optimizer/gi/db'
import { rotationName } from '@genshin-optimizer/gi/db'
import {
  allArtifactData,
  getCharSheet,
  getWeaponSheet,
  reactionData,
  resonanceData,
} from '@genshin-optimizer/gi/sheets'
import { z } from 'zod'
import { memberDataReader } from './rotation'
import type { SheetStates } from './stellarNames'
import { attackPathOf, isEmptyHit, sheetStatesOf } from './stellarNames'
import { customTargetNode } from './targetNode'

/** The attacks that Stellar Optimizer exports, as far as they are used here. */
const buffSchema = z.object({
  owner: z.string(),
  path: z.array(z.string()),
})
const attackSchema = z.object({
  path: z.array(z.string()),
  hits: z.number().nonnegative(),
  hitMode: z.enum(['global', 'avgHit', 'hit', 'critHit']).catch('avgHit'),
  reaction: z.string().optional().catch(undefined),
  infusionAura: z.string().optional().catch(undefined),
  bonusStats: z.record(z.string(), z.number()).catch({}),
  limits: z
    .array(buffSchema.extend({ hits: z.number().nonnegative() }))
    .catch([]),
  states: z.array(buffSchema.extend({ value: z.string() })).catch([]),
  onField: z.string().optional().catch(undefined),
  // not calculated here
  talentMultiplier: z.unknown(),
  reactionContributors: z.unknown(),
  healing: z.unknown(),
  statSnapshots: z.unknown(),
})
const exportSchema = z.object({
  type: z.literal('StellarOptimizer.TeamRotation'),
  version: z.literal(1),
  attacks: z.record(z.string(), z.array(attackSchema)),
  /** The buffs that are off for every attack that does not name them. */
  rotationBuffs: z.array(buffSchema).catch([]),
  rotationTime: z.number().positive().optional().catch(undefined),
  onField: z.string().optional().catch(undefined),
})
type StellarAttack = z.infer<typeof attackSchema>
type Buff = z.infer<typeof buffSchema>

const ignoredFields = [
  'talentMultiplier',
  'reactionContributors',
  'healing',
  'statSnapshots',
] as const

/** What the import had to leave out, by what the user can recognize. */
export type RotationImportReport = {
  /** Hits per rotation that were taken. */
  hits: Partial<Record<CharacterKey, number>>
  /** Characters with attacks that are not in the team. */
  missingCharacters: string[]
  /** Attacks that this app does not have. */
  unknownAttacks: { character: CharacterKey; path: string; hits: number }[]
  /** Buffs, or states of them, that this app does not have. */
  unknownBuffs: { owner: string; path: string; value?: string }[]
  /** Weapons whose buffs the rotation has, but the member another weapon. */
  otherWeapons: { character: CharacterKey; weapon: WeaponKey }[]
  /** Hits per rotation with details that are not calculated. */
  simplified: { field: (typeof ignoredFields)[number]; hits: number }[]
}

/**
 * The attacks exported by Stellar Optimizer as a rotation of this team;
 * undefined if the text is something else. Stellar Optimizer began as a copy of
 * this app, so formulas and conditionals mostly have the same names, and
 * `stellarNames` has the others. What is in neither is left out and reported.
 */
export function importStellarRotation(
  database: ArtCharDatabase,
  teamId: string,
  text: string,
  name: string
): { rotation: TeamRotation; report: RotationImportReport } | undefined {
  const parsed = exportSchema.safeParse(parseJson(text))
  if (!parsed.success) return undefined
  const { attacks, rotationBuffs, rotationTime, onField } = parsed.data

  const members = new Map(
    (database.teams.get(teamId)?.loadoutData ?? []).flatMap((loadout) => {
      const key = database.teamChars.get(loadout?.teamCharId)?.key
      return loadout && key ? [[key as string, { key, loadout }] as const] : []
    })
  )
  const memberKey = (key: string | undefined) =>
    key === undefined ? undefined : members.get(key)?.key
  const dataOf = memberDataReader(database, teamId)
  const valuesOf = createConditionalReader(database)

  const report: RotationImportReport = {
    hits: {},
    missingCharacters: Object.keys(attacks).filter(
      (key) => attacks[key].length && !members.has(key)
    ),
    unknownAttacks: [],
    unknownBuffs: [],
    otherWeapons: [],
    simplified: [],
  }
  const unknownBuffs = new Map<
    string,
    RotationImportReport['unknownBuffs'][number]
  >()
  const otherWeapons = new Map<
    string,
    RotationImportReport['otherWeapons'][number]
  >()

  /** The buff as the calculator knows it, or nothing if it is of no use. */
  function buffState(
    { owner, path }: Buff,
    value: string
  ): RotationBuffState | undefined {
    const member = memberKey(owner)
    // the buffs of a character that is not in the team
    if (!member && owner !== 'team') return undefined
    const [sheet, conditional] = path
    const values =
      path.length === 2
        ? valuesOf(member ?? 'team', sheet, conditional)
        : undefined
    const label = { owner, path: path.join('.') }
    if (!values) {
      unknownBuffs.set(JSON.stringify(label), label)
      return undefined
    }
    // no stacks
    if (value === '0' && values !== 'any' && !values.has(value)) value = ''
    if (value && values !== 'any' && !values.has(value)) {
      unknownBuffs.set(JSON.stringify([label, value]), { ...label, value })
      value = ''
    }
    if (value && member && allWeaponKeys.includes(sheet as WeaponKey)) {
      const weapon = sheet as WeaponKey
      const { loadout } = members.get(member)!
      if (database.teams.getLoadoutWeapon(loadout).key !== weapon)
        otherWeapons.set(`${member} ${weapon}`, { character: member, weapon })
    }
    return { owner: member ?? 'team', path: [sheet, conditional], value }
  }

  const unknownAttacks = new Map<
    string,
    RotationImportReport['unknownAttacks'][number]
  >()
  const simplified = new Map<(typeof ignoredFields)[number], number>()

  const buffs: RotationBuffState[] = []
  const buffIndex = new Map<string, number>()
  function indexOf(buff: RotationBuffState): number {
    const key = JSON.stringify([buff.owner, buff.path, buff.value])
    let index = buffIndex.get(key)
    if (index === undefined) {
      index = buffs.push(buff) - 1
      buffIndex.set(key, index)
    }
    return index
  }
  const moments = new Map<string, RotationMoment>()
  function addHits(
    character: CharacterKey,
    attack: StellarAttack,
    hits: number,
    off: readonly Buff[]
  ) {
    const active = memberKey(attack.onField) ?? memberKey(onField)
    // by whose they are and the sheet, whose names may depend on each other
    const sheets = new Map<string, { owner: string; states: SheetStates }>()
    const states = new Map<string, RotationBuffState>()
    const set = (buff: Buff, value: string) => {
      const { owner, path } = buff
      if (path.length !== 2) {
        buffState(buff, value) // to report it
        return
      }
      const key = JSON.stringify([owner, path[0]])
      const known = sheets.get(key) ?? { owner, states: {} }
      sheets.set(key, known)
      known.states[path[1]] = value
    }
    for (const buff of rotationBuffs) set(buff, '')
    for (const state of attack.states) set(state, state.value)
    for (const buff of off) set(buff, '')
    const hit = { character, onField: active, path: attack.path }
    let own: SheetStates = {}
    for (const [key, { owner, states: theirs }] of sheets) {
      const [, sheet] = JSON.parse(key) as [string, string]
      const here = sheetStatesOf(sheet, theirs, hit)
      if (owner === character && sheet === character) own = here
      for (const [name, value] of Object.entries(here)) {
        const state = buffState({ owner, path: [sheet, name] }, value)
        if (state) states.set(JSON.stringify([state.owner, state.path]), state)
      }
    }
    const path = attackPathOf(character, attack.path, own)
    if (!customTargetNode(dataOf(character), path)) {
      const name = attack.path.join('.')
      const id = `${character} ${name}`
      const known = unknownAttacks.get(id)
      if (known) known.hits += hits
      else unknownAttacks.set(id, { character, path: name, hits })
      return
    }
    for (const field of ignoredFields)
      if (attack[field] !== undefined)
        simplified.set(field, (simplified.get(field) ?? 0) + hits)
    const indices = [...states.values()].map(indexOf).sort((a, b) => a - b)
    const key = JSON.stringify([active, indices])
    let moment = moments.get(key)
    if (!moment) {
      moment = {
        ...(active && { onField: active }),
        buffs: indices,
        hits: [],
      }
      moments.set(key, moment)
    }
    const { hitMode, reaction, infusionAura, bonusStats } = attack
    // the database checks the keys that are only strings here
    const target = {
      path,
      hitMode,
      ...(reaction && { reaction }),
      ...(infusionAura && { infusionAura }),
      bonusStats,
      description: '',
    } as Omit<RotationMoment['hits'][number]['target'], 'weight'>
    const same = moment.hits.find(({ character: other, target: known }) => {
      const { weight: _, ...rest } = known
      return other === character && JSON.stringify(rest) === stringOf(target)
    })
    if (same) same.target.weight += hits
    else moment.hits.push({ character, target: { ...target, weight: hits } })
    report.hits[character] = (report.hits[character] ?? 0) + hits
  }

  for (const [key, list] of Object.entries(attacks)) {
    const character = memberKey(key)
    if (!character) continue
    for (const attack of list) {
      if (!attack.hits || isEmptyHit(character, attack.path)) continue
      for (const { hits, off } of splitByLimits(attack))
        addHits(character, attack, hits, off)
    }
  }
  report.unknownAttacks = [...unknownAttacks.values()]
  report.unknownBuffs = [...unknownBuffs.values()]
  report.otherWeapons = [...otherWeapons.values()]
  report.simplified = [...simplified].map(([field, hits]) => ({ field, hits }))
  return {
    rotation: {
      name: rotationName(name),
      ...(rotationTime && { time: rotationTime }),
      buffs,
      moments: [...moments.values()],
    },
    report,
  }
}

const stringOf = (value: unknown) => JSON.stringify(value)

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The hits of an attack by the buffs that no longer cover them: a limited buff
 * covers the first hits only.
 */
function splitByLimits({
  hits,
  limits,
}: StellarAttack): { hits: number; off: Buff[] }[] {
  const starts = [...new Set([0, ...limits.map((limit) => limit.hits)])].sort(
    (a, b) => a - b
  )
  return starts.flatMap((start, i) => {
    const end = Math.min(starts[i + 1] ?? hits, hits)
    return end > start
      ? [
          {
            hits: end - start,
            off: limits.filter((limit) => limit.hits <= start),
          },
        ]
      : []
  })
}

type ConditionalValues = Set<string> | 'any'

/**
 * Finds the states of conditionals in the formulas that read them: undefined
 * for one that no formula of the owner reads.
 */
function createConditionalReader(database: ArtCharDatabase) {
  const known = new Map<unknown, Map<string, ConditionalValues>>()
  function conditionalsOf(data: unknown) {
    let found = known.get(data)
    if (!found) {
      found = findConditionals(data)
      known.set(data, found)
    }
    return found
  }
  return (
    owner: CharacterKey | 'team',
    sheet: string,
    name: string
  ): ConditionalValues | undefined => {
    const sources =
      owner === 'team'
        ? [resonanceData, reactionData]
        : [
            getCharSheet(owner, database.gender)?.data,
            getWeaponSheet(sheet as WeaponKey)?.data,
            allArtifactData,
            resonanceData,
          ]
    const key = conditionalKey(sheet as ArtifactSetKey, name)
    for (const data of sources) {
      const values = data && conditionalsOf(data).get(key)
      if (values) return values
    }
    return undefined
  }
}

const conditionalKey = (sheet: string, name: string) =>
  JSON.stringify([sheet, name])

/** The conditionals that formulas read, with the values they tell apart. */
function findConditionals(data: unknown): Map<string, ConditionalValues> {
  type AnyNode = {
    operation?: string
    path?: string[]
    operands?: AnyNode[]
    table?: Record<string, unknown>
    value?: unknown
  }
  const found = new Map<string, ConditionalValues>()
  const keyOf = (node: AnyNode | undefined) =>
    node?.operation === 'read' && node.path?.[0] === 'conditional'
      ? conditionalKey(node.path[1], node.path[2])
      : undefined
  function add(key: string, values: unknown[]) {
    const all = found.get(key) ?? new Set<string>()
    found.set(key, all)
    if (all === 'any') return
    // told apart in some other way
    if (values.some((value) => typeof value !== 'string')) found.set(key, 'any')
    else for (const value of values) all.add(value as string)
  }
  const seen = new Set<unknown>()
  const open: unknown[] = [data]
  while (open.length) {
    const item = open.pop()
    if (!item || typeof item !== 'object' || seen.has(item)) continue
    seen.add(item)
    const node = item as AnyNode
    const operands = node.operands ?? []
    if (node.operation === 'lookup') {
      const key = keyOf(operands[0])
      if (key) add(key, Object.keys(node.table!))
    } else if (node.operation === 'match') {
      const [a, b] = operands
      const key = keyOf(a) ?? keyOf(b)
      if (key) add(key, [(keyOf(a) ? b : a)?.value])
    } else
      for (const operand of operands) {
        const key = keyOf(operand)
        if (key) add(key, [undefined])
      }
    for (const [key, value] of Object.entries(item)) {
      if (key === 'info') continue
      // read as it is, not by another node
      if (!node.operation && !Array.isArray(item)) {
        const read = keyOf(value)
        if (read) add(read, [undefined])
      }
      open.push(value)
    }
  }
  return found
}
