import type {
  ArtifactSetKey,
  ArtifactSlotKey,
  MainStatKey,
  SubstatKey,
} from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ICachedArtifact } from '@genshin-optimizer/gi/db'
import {
  dynRead,
  type OptNode,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import type { Build } from '../upOpt'
import { refitBuilds } from './refit'

const mains: Record<ArtifactSlotKey, MainStatKey> = {
  flower: 'hp',
  plume: 'atk',
  sands: 'atk_',
  goblet: 'atk_',
  circlet: 'atk_',
}
function artifact(
  id: string,
  slotKey: ArtifactSlotKey,
  setKey: ArtifactSetKey,
  subs: [SubstatKey, number][],
  level = 20
) {
  return {
    id,
    slotKey,
    setKey,
    level,
    rarity: 5,
    mainStatKey: mains[slotKey],
    substats: subs.map(([key, value]) => ({
      key,
      value,
      accurateValue: value,
      initialValue: value,
    })),
  } as unknown as ICachedArtifact
}
const fresh = (id: string, slot: ArtifactSlotKey, set: ArtifactSetKey) =>
  artifact(
    id,
    slot,
    set,
    [
      ['critDMG_', 7.8],
      ['critRate_', 3.9],
      ['hp', 299],
      ['def', 23],
    ],
    0
  )
const bonus = (set: ArtifactSetKey, count: number, value: number) =>
  threshold(dynRead(set), count, value, 0)
const damage = (...bonuses: ReturnType<typeof bonus>[]) =>
  prod(
    sum(1, dynRead('critDMG_'), dynRead('critRate_')),
    sum(1, ...bonuses)
  ) as OptNode
const build = (...arts: ICachedArtifact[]) =>
  Object.fromEntries(
    allArtifactSlotKeys.map((slot) => [
      slot,
      arts.find((a) => a.slotKey === slot),
    ])
  ) as Build

const good: [SubstatKey, number][] = [['critDMG_', 20]]
const plain: [SubstatKey, number][] = [['critDMG_', 5]]
/** Four pieces of a set and a good piece of another in the circlet. */
const worn = [
  ...(['flower', 'plume', 'sands', 'goblet'] as const).map((slot) =>
    artifact(`noblesse-${slot}`, slot, 'NoblesseOblige', plain)
  ),
  artifact('off-circlet', 'circlet', 'GladiatorsFinale', good),
]
const four = bonus('NoblesseOblige', 4, 0.5)

describe('refitBuilds', () => {
  it('moves the free slot to an off-set upgrade', () => {
    const spare = artifact('spare', 'circlet', 'NoblesseOblige', good)
    const { value, current, best, bases } = refitBuilds({
      nodes: [damage(four)],
      minima: [],
      current: build(...worn),
      pool: [...worn, spare],
      upgrades: [{ art: fresh('new', 'flower', 'GladiatorsFinale') }],
    })
    // the set is complete either way, and the worn build stays
    expect(value).toBe(current)
    expect(best.circlet).toBe('off-circlet')
    expect(bases[0]).toEqual({
      plume: 'noblesse-plume',
      sands: 'noblesse-sands',
      goblet: 'noblesse-goblet',
      circlet: 'spare',
    })
  })

  it('completes another set around its piece', () => {
    const others = (['plume', 'sands', 'goblet'] as const).map((slot) =>
      artifact(`troupe-${slot}`, slot, 'WanderersTroupe', plain)
    )
    const input = {
      nodes: [damage(four, bonus('WanderersTroupe', 4, 0.6))],
      minima: [],
      current: build(...worn),
      pool: [...worn, ...others],
      upgrades: [{ art: fresh('new', 'flower', 'WanderersTroupe') }],
    }
    const { value, current, bases } = refitBuilds(input)
    expect(value).toBe(current)
    expect(bases[0]).toEqual({
      plume: 'troupe-plume',
      sands: 'troupe-sands',
      goblet: 'troupe-goblet',
      circlet: 'off-circlet',
    })
    // not if the filter excludes the set
    const excluded = refitBuilds({
      ...input,
      rules: { sets: { WanderersTroupe: [0, 1, 2, 3] }, rainbow: [0, 1, 2, 3] },
    })
    expect(excluded.bases[0]?.sands).toBe('noblesse-sands')
  })

  it('compares with the best build of finished artifacts', () => {
    const better = artifact('better', 'circlet', 'GladiatorsFinale', [
      ['critDMG_', 40],
    ])
    const { value, current, best, bases } = refitBuilds({
      nodes: [damage(four)],
      minima: [],
      current: build(...worn),
      pool: [...worn, better],
      upgrades: [{ art: fresh('new', 'goblet', 'NoblesseOblige') }],
    })
    expect(value).toBeGreaterThan(current)
    expect(best.circlet).toBe('better')
    expect(bases[0]?.circlet).toBe('better')
  })

  it('reaches the minimum with another slot', () => {
    const recharge: [SubstatKey, number][] = [['enerRech_', 20]]
    const charged = artifact('charged', 'circlet', 'GladiatorsFinale', [
      ...plain,
      ...recharge,
    ])
    const { bases } = refitBuilds({
      nodes: [damage(four), dynRead('enerRech_') as OptNode],
      minima: [0.2],
      current: build(
        artifact('worn-flower', 'flower', 'NoblesseOblige', recharge),
        ...worn.slice(1)
      ),
      pool: [...worn.slice(1), charged],
      upgrades: [{ art: fresh('new', 'flower', 'NoblesseOblige') }],
    })
    expect(bases[0]?.circlet).toBe('charged')
  })

  it('keeps the worn build if changing more has no use', () => {
    const { bases } = refitBuilds({
      nodes: [damage(four)],
      minima: [],
      current: build(...worn),
      pool: worn,
      upgrades: [
        { art: fresh('new', 'flower', 'NoblesseOblige') },
        {
          art: worn[4],
          reshape: { affixes: ['critDMG_', 'critRate_'], mintotal: 2 },
        },
      ],
    })
    expect(bases[0]).toEqual({
      plume: 'noblesse-plume',
      sands: 'noblesse-sands',
      goblet: 'noblesse-goblet',
      circlet: 'off-circlet',
    })
    expect(bases[1]?.circlet).toBeUndefined()
  })
})
