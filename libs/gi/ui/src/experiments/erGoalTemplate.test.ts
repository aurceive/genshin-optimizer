import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import {
  ArtCharDatabase,
  validateCustomMultiTarget,
} from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'

// The soft energy recharge goal template users import as a multi-target:
// ERT(ER, goal) = u^64 / (u^64 + 1) with u = ER / goal.
const template = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../tools/team-optimizer/templates/er-goal.json',
      import.meta.url
    ),
    'utf8'
  )
)

const hill = (er: number, goal: number) => {
  const p = (er / goal) ** 64
  return p / (p + 1)
}

function evaluateAt(erRolls: number, erSands: boolean) {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const chars = [
    ['Mitya', 'MagicGuide'],
    ['Odette', 'FavoniusSword'],
    ['Valeriy', 'FavoniusSword'],
    ['Sucrose', 'MagicGuide'],
  ] as const
  const goal = validateCustomMultiTarget(template)
  if (!goal) throw new Error('template does not validate')
  const ids = chars.map(([key, weapon], member) => {
    db.chars.set(key, {
      key,
      level: 90,
      ascension: 6,
      constellation: 0,
      talent: { auto: 9, skill: 9, burst: 9 },
    })
    db.weapons.new({
      key: weapon,
      level: 90,
      ascension: 6,
      refinement: 1,
      location: key,
      lock: false,
    })
    for (const [index, slotKey] of allArtifactSlotKeys.entries())
      db.arts.new({
        setKey: 'WanderersTroupe',
        slotKey,
        rarity: 5,
        level: 20,
        mainStatKey: (
          [
            'hp',
            'atk',
            member === 0 && erSands ? 'enerRech_' : 'atk_',
            'atk_',
            'critRate_',
          ] as const
        )[index],
        substats:
          // a substat may not repeat the main stat (ER sands)
          member === 0 && index < erRolls && !(erSands && index === 2)
            ? [{ key: 'enerRech_', value: 13 }]
            : [],
        location: key,
        lock: false,
      })
    return db.teamChars.new(key, {
      customMultiTargets: [
        goal,
        {
          name: 'ER',
          description: undefined,
          targets: [
            {
              weight: 1,
              path: ['basic', 'enerRech_'],
              hitMode: 'avgHit',
              bonusStats: {},
              description: '',
            },
          ],
        },
      ],
    })
  })
  const teamId = db.teams.new({
    loadoutData: ids.map((teamCharId) => ({
      teamCharId,
      buildType: 'equipped',
      buildId: '',
      buildTcId: '',
      compare: false,
      compareType: 'equipped',
      compareBuildId: '',
      compareBuildTcId: '',
    })),
  })
  const evaluator = createTeamCandidateEvaluator(
    db,
    teamId,
    { teamCharId: ids[0], customTarget: goal.name },
    [
      {
        target: { teamCharId: ids[0], customTarget: 'ER' },
        minimum: -1e300,
      },
    ]
  )
  const { objective, constraints } = evaluator.evaluate(evaluator.initial)
  return { soft: objective, er: constraints[0] }
}

describe('soft energy recharge goal template', () => {
  it('imports and equals u^64 / (u^64 + 1) through the calculator', () => {
    const seen: number[] = []
    for (const erSands of [false, true])
      for (const rolls of [0, 2, 5]) {
        const { soft, er } = evaluateAt(rolls, erSands)
        seen.push(er)
        expect(soft).toBeCloseTo(hill(er, 1.8), 12)
      }
    // the samples straddle the 180% goal
    expect(Math.min(...seen)).toBeLessThan(1.8)
    expect(Math.max(...seen)).toBeGreaterThan(1.8)
  })
})
