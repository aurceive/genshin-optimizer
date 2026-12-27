import type { CharacterKey } from '@genshin-optimizer/gi/consts'

/**
 * Stellar Optimizer split off from this app, so what was added to both since,
 * mostly the characters and weapons of 7.x, has names of its own there. This is
 * how those names are called here. Names that are not listed are the same.
 */

/** The states of the conditionals of one sheet; '' is off. */
export type SheetStates = Record<string, string>
/** What the names of a hit can depend on. */
export type StellarHit = {
  character: string
  onField: string | undefined
  path: readonly string[]
}

/**
 * Rewrites the states of a sheet for a hit. Conditionals without a state here
 * are left to the settings of the member, so a name that Stellar Optimizer does
 * not mention must not appear in the result either.
 */
type StateRule = (states: SheetStates, hit: StellarHit) => SheetStates

/** Another name for a conditional, and for its states where those differ. */
const renamed =
  (from: string, to: string, values: Record<string, string> = {}): StateRule =>
  ({ [from]: value, ...rest }) =>
    value === undefined ? rest : { ...rest, [to]: values[value] ?? value }

const on = (condition: boolean) => (condition ? 'on' : '')

const stateRules: Record<string, StateRule[]> = {
  Valeriy: [
    renamed('offensiveDirective', 'chargedOffensive'),
    renamed('a0StellarRadianceSc', 'a0StellarRadianceSc', { on: 'sc' }),
    // The larger shield of C2 is not calculated here, and is no DMG
    ({ c2Excess: _, ...rest }) => rest,
  ],
  Mitya: [
    renamed('a0StellarRadianceSc', 'a0StellarRadianceSc', { on: 'sc' }),
    // One state there for all that the Detection Core does
    ({ detectionCore: core, gradientBeacons: beacons, ...rest }) =>
      core === undefined
        ? rest
        : {
            ...rest,
            c1Core: on(!!core),
            c2CoreField: on(!!core),
            c2CoreType: core,
            a1Beacons: core === 'steady' ? (beacons ?? '') : '',
            // each Gradient Beacon is a hit of its own there
            skillDetonation: '',
          },
  ],
  Anastasya: [
    renamed('a0StellarRadianceSc', 'a0StellarRadiance', { on: 'sc' }),
    renamed('burstActive', 'newWorld'),
    ({ accolades, ...rest }) =>
      accolades === undefined
        ? rest
        : {
            ...rest,
            accolades: on(!!accolades),
            sealedSelf: on(accolades === 'loveSeal'),
            sealedTeam: on(accolades === 'honorSeal'),
          },
    // C2 and C6 last as long as the Blessing there, unless they are timed
    ({ c2LoveWindow, c2HonorWindow, c6LoveWindow, c6HonorWindow, ...rest }) => {
      const { blessing } = rest
      if (blessing === undefined) return rest
      const [c2, c6] =
        blessing === 'honor'
          ? [c2HonorWindow, c6HonorWindow]
          : [c2LoveWindow, c6LoveWindow]
      return {
        ...rest,
        c2Skill: on(!!blessing && c2 !== 'off'),
        c6Skill: on(!!blessing && c6 !== 'off'),
      }
    },
  ],
  Danica: [
    renamed('a0StellarRadianceSc', 'a0StellarRadianceSc', { on: 'sc' }),
    renamed('maidForm', 'form', { defense: 'guard', battle: 'cleaner' }),
    renamed('burstEnhanced', 'burst'),
    // Her own share of the C2 bonus has a state of its own there
    ({ c2Toast, c2SelfToast, ...rest }) =>
      c2Toast === undefined && c2SelfToast === undefined
        ? rest
        : { ...rest, c2Chorus: on(!!c2Toast || !!c2SelfToast) },
    // This C2 bonus is an attack of its own there
    (states, { character, path }) =>
      character === 'Danica'
        ? { ...states, c2Edict: on(path.join('.') === 'skill.decreeDmg') }
        : states,
  ],
  Vodyanitsa: [
    // There a hit has the bonus or not; here a character on or off the field
    ({ a4Hit, ...rest }, { character, onField }) =>
      a4Hit
        ? {
            ...rest,
            a4LeadVocal: on(character === onField),
            a4Chorus: on(character !== onField),
          }
        : rest,
  ],
  Silverdawn: [renamed('whiteCrownsBequest', 'bequest')],
  BlazingLionfang: [renamed('reforgedBlade', 'spark')],
  TorrentsOfSpring: [
    ({ royalDecree: decree, ...rest }) =>
      decree === undefined
        ? rest
        : {
            ...rest,
            measure: on(!!decree),
            enhanced: on(decree === 'complete'),
          },
  ],
  TheDaybreakChronicles: [
    // Stacks by the type of the attack there
    (
      { normalStacks, skillStacks, burstStacks, ...rest },
      { path: [talent] }
    ) => {
      const stacks = { normal: normalStacks, skill: skillStacks }
      const passive =
        talent === 'burst'
          ? burstStacks
          : talent === 'normal' || talent === 'skill'
            ? stacks[talent]
            : undefined
      const known = [normalStacks, skillStacks, burstStacks].some(
        (value) => value !== undefined
      )
      return known ? { ...rest, passive: passive ?? '' } : rest
    },
  ],
}

/** The states as this app knows them. */
export function sheetStatesOf(
  sheet: string,
  states: SheetStates,
  hit: StellarHit
): SheetStates {
  // the names come from a file, so they could be those of any property
  const rules = Object.entries(stateRules).find(([key]) => key === sheet)?.[1]
  return (rules ?? []).reduce((current, rule) => rule(current, hit), states)
}

type AttackNames = Record<
  string,
  string | ((states: SheetStates) => string | undefined)
>
const attackNames: Partial<Record<CharacterKey, AttackNames>> = {
  Valeriy: {
    'skill.dmg': 'skill.skillDmg',
    'skill.shield': 'skill.skillShield',
    'skill.electroShield': 'skill.skillShield_electro',
    'burst.dmg': 'burst.skillDmg',
  },
  Mitya: {
    'charged.gradientDmg': 'charged.detonationDmg',
    'charged.gradientStellarDmg': 'charged.detonationStellarDmg',
    'skill.steadyCoreDmg': 'skill.steadyDmg',
    'skill.steadyConsumeDmg': 'skill.steadyConsumptionDmg',
    'skill.steadyDetonateDmg': 'skill.steadyDetonationDmg',
    'burst.dmg': 'burst.skillDmg',
  },
  Anastasya: {
    'charged.fullyCharged': 'charged.fullyAimed',
    // Here the Cryo hits have another name while some of them are Stellar
    'skill.crownDmg': ({ a0StellarRadiance: radiance }) =>
      radiance ? 'skill.crownRadianceDmg' : 'skill.crownDmg',
    'skill.crownSc': 'skill.crownScDmg',
    'skill.crownSs': 'skill.crownSsDmg',
    ...Object.fromEntries(
      [0, 1, 2, 3, 4].flatMap((i): [string, AttackNames[string]][] => [
        [
          `skill.honor${i}`,
          ({ a0StellarRadiance: radiance }) =>
            radiance ? `skill.spearRadiance${i}` : `skill.spear${i}`,
        ],
        [`skill.honor${i}Sc`, `skill.spearSc${i}`],
        [`skill.honor${i}Ss`, `skill.spearSs${i}`],
      ])
    ),
    'burst.loveDmg': 'burst.newWorldDmg',
    'burst.crownSc': 'burst.crownAddlScDmg',
    'burst.crownSs': 'burst.crownAddlSsDmg',
    'burst.triumphSc': 'burst.triumphScDmg',
    'burst.triumphSs': 'burst.triumphSsDmg',
    'burst.evernightSc': 'burst.evernightScDmg',
    'burst.evernightSs': 'burst.evernightSsDmg',
    'burst.doom1Dmg': 'burst.doomDmg',
    ...Object.fromEntries(
      [0, 1, 2].flatMap((i) => [
        [`burst.doom${i}Sc`, `burst.doomSc${i}`],
        [`burst.doom${i}Ss`, `burst.doomSs${i}`],
      ])
    ),
    'constellation6.triumphSc': 'constellation6.triumphScDmg',
    'constellation6.triumphSs': 'constellation6.triumphSsDmg',
    'constellation6.doom3Sc': 'constellation6.doomScDmg',
    'constellation6.doom3Ss': 'constellation6.doomSsDmg',
  },
  Danica: {
    'skill.dmg': 'skill.skillDmg',
    'skill.entryDmg': 'skill.protectDmg',
    'skill.onFieldDmg': 'skill.purgeDmg',
    'skill.decreeDmg': 'skill.purgeDmg',
    'skill.shield': 'skill.skillShield',
    'skill.electroShield': 'skill.skillShield_electro',
    'burst.defenseAtk': 'burst.burstGuard_atk',
    'burst.hit1ScDmg': 'burst.hit1StellarDmg',
    'burst.hit5ScDmg': 'burst.hit5StellarDmg',
  },
}

/** Where the formula of an attack is here, given the character's own states. */
export function attackPathOf(
  character: CharacterKey,
  path: string[],
  states: SheetStates
): string[] {
  const name = path.join('.')
  if (name === 'weapon:BlazingLionfang.switchInDmg')
    return ['weapon:BlazingLionfang', 'dmg']
  const known = Object.entries(attackNames[character] ?? {}).find(
    ([key]) => key === name
  )?.[1]
  const here = typeof known === 'function' ? known(states) : known
  return here?.split('.') ?? path
}

/** Casts that are hits without DMG there, and nothing here. */
export const isEmptyHit = (character: CharacterKey, path: readonly string[]) =>
  (character === 'Lohen' || character === 'Zibai') &&
  path.join('.') === 'skill.castDmg'
