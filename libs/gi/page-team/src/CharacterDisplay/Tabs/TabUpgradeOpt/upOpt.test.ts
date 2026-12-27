import { SandboxStorage } from '@genshin-optimizer/common/database'
import { objKeyMap } from '@genshin-optimizer/common/util'
import type {
  ArtifactSlotKey,
  MainStatKey,
  SubstatKey,
} from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { NumNode } from '@genshin-optimizer/gi/wr'
import {
  customRead,
  optimize,
  prod,
  softGoal,
  sum,
} from '@genshin-optimizer/gi/wr'
import { UpOptCalculatorV2 } from './upOpt'

const stat = (key: string) => customRead(['dyn', key])
const damage = sum(
  1,
  prod(sum(0.05, stat('critRate_')), sum(0.5, stat('critDMG_')))
)
const recharge = sum(1, stat('enerRech_'))

/** Circlets in place of one whose 6.5% recharge the build needs for 158%. */
function upgrades(nodes: NumNode[], thresholds: number[]) {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const add = (
    slotKey: ArtifactSlotKey,
    mainStatKey: MainStatKey,
    level: number,
    substats: [SubstatKey, number][]
  ) =>
    db.arts.get(
      db.arts.new({
        setKey: 'NoblesseOblige',
        slotKey,
        rarity: 5,
        level,
        mainStatKey,
        substats: substats.map(([key, value]) => ({ key, value })),
        location: '',
        lock: false,
      })
    )!
  const mains = {
    flower: 'hp',
    plume: 'atk',
    sands: 'enerRech_',
    goblet: 'atk_',
    circlet: 'critRate_',
  } as const
  const build = objKeyMap(allArtifactSlotKeys, (slot) =>
    add(
      slot,
      mains[slot],
      20,
      slot === 'circlet' ? [['enerRech_', 6.5]] : [['critDMG_', 7.8]]
    )
  )
  const candidate = add('circlet', 'critRate_', 16, [
    ['critDMG_', 28],
    ['atk_', 5.8],
    ['hp_', 5.8],
    ['def_', 7.3],
  ])
  const { candidates } = new UpOptCalculatorV2(
    optimize(nodes, {}),
    thresholds,
    build,
    [candidate],
    { enabled: false, minTotal: 2 },
    { enabled: false } as never
  )
  return candidates.map(({ result }) => result)
}

it('sees an upgrade that loses recharge if the goal has a price, not a limit', () => {
  // the build is at 158.3%, and the candidate leaves it at 151.8%
  const goal = 1.58
  expect(upgrades([damage, recharge], [0, goal])).toEqual([])
  const [priced] = upgrades([prod(damage, softGoal(recharge, goal))], [0])
  expect(priced.p).toBeGreaterThan(0.99)
  // a loss of recharge that the damage does not make up for is no upgrade
  const [dear] = [
    ...upgrades([prod(damage, softGoal(recharge, goal, 20))], [0]),
  ]
  expect(dear?.p ?? 0).toBeLessThan(0.01)
})

it('counts an upgrade in the build found for it', () => {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const add = (slotKey: 'flower' | 'plume', level: number, critDMG_: number) =>
    db.arts.get(
      db.arts.new({
        setKey: 'NoblesseOblige',
        slotKey,
        rarity: 5,
        level,
        mainStatKey: slotKey === 'flower' ? 'hp' : 'atk',
        substats: [
          { key: 'critDMG_', value: critDMG_ },
          { key: 'critRate_', value: 3.9 },
          { key: 'atk_', value: 5.8 },
          { key: 'def_', value: 7.3 },
        ],
        location: '',
        lock: false,
      })
    )!
  const worn = {
    ...objKeyMap(allArtifactSlotKeys, () => undefined),
    flower: add('flower', 20, 7.8),
    plume: add('plume', 20, 7.8),
  }
  const best = { ...worn, plume: add('plume', 20, 28) }
  const art = add('flower', 0, 7.8)
  const calculator = (base: typeof worn | undefined) =>
    new UpOptCalculatorV2(
      optimize([damage], {}),
      [0],
      worn,
      [art],
      { enabled: false, minTotal: 2 },
      { enabled: false } as never,
      { best, get: () => base }
    )
  // compared with the best build, not with the worn one
  const { obj, candidates } = calculator(best)
  const alone = new UpOptCalculatorV2(
    optimize([damage], {}),
    [0],
    best,
    [art],
    { enabled: false, minTotal: 2 },
    { enabled: false } as never
  )
  expect(obj.threshold).toEqual(alone.obj.threshold)
  expect(candidates[0].result).toEqual(alone.candidates[0].result)
  // the worn plume is worse, and nothing fits where no build was found
  expect(calculator(worn).candidates[0]?.result.p ?? 0).toBeLessThan(
    candidates[0].result.p
  )
  expect(calculator(undefined).candidates).toEqual([])
})
