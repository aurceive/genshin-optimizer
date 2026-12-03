import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ICachedArtifact } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  constant,
  customRead,
  data,
  dynRead,
  lookup,
  resetData,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'
import {
  artifactInputKey,
  artifactInputValues,
  evaluateDependencyGraph,
  extractDependencyGraph,
  extractTeamDependencyGraph,
} from './teamDependencyGraph'

describe('symbolic WR graph', () => {
  it('resolves layered reads, reset contexts, and both lookup branches', () => {
    const a = artifactInputKey('a', 'art', 'eleMas')
    const b = artifactInputKey('b', 'art', 'eleMas')
    const stat = customRead(['art', 'eleMas'])
    stat.accu = 'add'
    const root = sum(
      stat,
      resetData(stat, { art: { eleMas: dynRead(b) } }),
      lookup(
        constant('yes'),
        {
          yes: data(stat, { art: { eleMas: constant(3) } }),
          no: dynRead(b),
        },
        0
      )
    )
    const graph = extractDependencyGraph(
      [
        {
          node: root,
          layers: [
            { art: { eleMas: dynRead(a) } },
            { art: { eleMas: constant(2) } },
          ],
        },
      ],
      new Set([a, b])
    )
    expect(graph.dynamicKeys).toEqual([a, b].sort())
    expect(evaluateDependencyGraph(graph, { [a]: 5, [b]: 7 })).toEqual([24])
    expect(() => evaluateDependencyGraph(graph, { [a]: 5 })).toThrow(
      'dynamic input'
    )
  })

  it('does not silently evaluate unresolved reads, but keeps inactive branches', () => {
    const missing = customRead(['missing'])
    const root = threshold(dynRead('choice'), 1, missing, constant(4))
    expect(() =>
      extractDependencyGraph([{ node: root, layers: [] }], new Set(['choice']))
    ).toThrow('Unresolved numeric reads in graph')
    const graph = extractDependencyGraph(
      [
        {
          node: root,
          layers: [],
        },
      ],
      new Set(['choice']),
      { allowUnresolvedReads: true }
    )
    expect(graph.nodes.some((node) => node.operation === 'missing')).toBe(true)
    expect(graph.unresolvedReads).toEqual([['missing']])
    expect(evaluateDependencyGraph(graph, { choice: 0 })).toEqual([4])
    expect(() => evaluateDependencyGraph(graph, { choice: 1 })).toThrow(
      'Unresolved numeric read'
    )
    expect(() =>
      extractDependencyGraph(
        [{ node: dynRead('unknown'), layers: [] }],
        new Set()
      )
    ).toThrow('Unknown dynamic read')
  })
})

function artifact(
  slotKey: ICachedArtifact['slotKey'],
  setKey: ICachedArtifact['setKey'],
  mainStatKey: ICachedArtifact['mainStatKey'],
  id: string
): ICachedArtifact {
  return {
    id,
    slotKey,
    setKey,
    mainStatKey,
    rarity: 5,
    level: 20,
    mainStatVal: 0,
    location: '',
    lock: false,
    substats: [],
    unactivatedSubstats: undefined,
  }
}

function fixture() {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const characters = [
    ['Mitya', 'MagicGuide'],
    ['Odette', 'FavoniusSword'],
    ['Valeriy', 'FavoniusSword'],
    ['Sucrose', 'MagicGuide'],
  ] as const
  const ids = characters.map(([key, weapon]) => {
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
    return db.teamChars.new(key, {
      conditional: key === 'Sucrose' ? { Sucrose: { skillHit: 'hit' } } : {},
      customMultiTargets:
        key === 'Mitya' || key === 'Valeriy'
          ? [
              {
                name: 'burst',
                description: undefined,
                targets: [
                  {
                    weight: 1,
                    path: ['burst', 'skillDmg'],
                    hitMode: 'avgHit',
                    bonusStats: {},
                    description: '',
                  },
                ],
              },
            ]
          : [],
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
  return { db, ids, teamId }
}

it('rejects custom paths that WR silently replaces with zero', () => {
  const { db, ids, teamId } = fixture()
  const member = db.teamChars.get(ids[0])!
  const target = member.customMultiTargets[0]
  db.teamChars.set(ids[0], {
    ...member,
    customMultiTargets: [
      { ...target, targets: [{ ...target.targets[0], path: ['missing'] }] },
    ],
  })
  expect(() =>
    extractTeamDependencyGraph(db, teamId, [
      { teamCharId: ids[0], customTarget: 'burst' },
    ])
  ).toThrow('Unresolved custom target path')
})

it('matches a real team calculator across teammate stats and set changes', () => {
  const { db, ids, teamId } = fixture()
  const targets = [ids[0], ids[2]].map((teamCharId) => ({
    teamCharId,
    customTarget: 'burst',
  }))
  const graph = extractTeamDependencyGraph(db, teamId, targets, {
    allowUnresolvedReads: true,
  })
  const sucroseEm = artifactInputKey(ids[3], 'art', 'eleMas')
  expect(graph.dynamicKeys).toContain(sucroseEm)
  expect(graph.dynamicKeys).toContain(
    artifactInputKey(ids[0], 'artSet', 'WanderersTroupe')
  )

  const builds: ICachedArtifact[][][] = [
    [[], [], [], []],
    [
      [
        artifact('sands', 'WanderersTroupe', 'eleMas', 'a'),
        artifact('flower', 'WanderersTroupe', 'hp', 'b'),
      ],
      [],
      [],
      [
        artifact('sands', 'Instructor', 'eleMas', 'c'),
        artifact('goblet', 'Instructor', 'eleMas', 'd'),
      ],
    ],
    [[], [], [], [artifact('sands', 'WanderersTroupe', 'eleMas', 'e')]],
  ]
  const scores: number[] = []
  for (const arts of builds) {
    const overrides = Object.fromEntries(
      ids.map((id, i) => [id, { art: arts[i] }])
    )
    const concrete = targets.map(({ teamCharId }) => {
      const member = db.teamChars.get(teamCharId)!
      const calc = getTeamDataCalc(
        db,
        teamId,
        db.gender,
        teamCharId,
        0,
        overrides
      )![member.key]!.target
      return calc.get(calc.data[0].display!['custom'][0]).value
    })
    const values = Object.assign(
      {},
      ...ids.map((id, i) => artifactInputValues(id, arts[i]))
    )
    const result = evaluateDependencyGraph(graph, values)
    result.forEach((value, i) => expect(value).toBeCloseTo(concrete[i], 8))
    scores.push(result[0])
  }
  expect(scores[0]).not.toBe(scores[1])
  expect(scores[0]).not.toBe(scores[2])
})

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private team baseline',
  () => {
    it('matches both concrete custom targets', () => {
      const inputData = JSON.parse(
        readFileSync(process.env['GO_TEAM_BASELINE_EXPORT']!, 'utf8')
      )
      const db = new ArtCharDatabase(1, new SandboxStorage({}))
      const imported = db.importGOOD(inputData, false, false, true)
      expect(
        imported.characters.invalid.length +
          imported.weapons.invalid.length +
          imported.artifacts.invalid.length
      ).toBe(0)
      const team = db.teams.get('team_77')!
      const ids = team.loadoutData.map((loadout) => loadout!.teamCharId)
      const find = (key: string) =>
        ids.find((id) => db.teamChars.get(id)?.key === key)!
      const targets = [
        { teamCharId: find('Mitya'), customTarget: 'DMG*ERM' },
        { teamCharId: find('Valeriy'), customTarget: 'Fav prob' },
      ]
      const graph = extractTeamDependencyGraph(db, 'team_77', targets, {
        allowUnresolvedReads: true,
      })
      expect(graph.dynamicKeys).toContain(
        artifactInputKey(find('Sucrose'), 'art', 'eleMas')
      )
      console.log(
        `team_77 graph: ${graph.nodes.length} nodes, ${graph.dynamicKeys.length} dynamic inputs, ${graph.unresolvedReads.length} unresolved reads`
      )
      const selected = team.loadoutData.map((loadout) => {
        const artifacts = db.teams.getLoadoutArtifacts(loadout!)
        return allArtifactSlotKeys.map((slot) => {
          const art = artifacts[slot]
          if (!art) throw new Error(`Missing ${slot}`)
          return art
        })
      })
      const builds = [selected]
      for (let i = 0; i < ids.length; i++) {
        const next = (i + 1) % ids.length
        const slot = selected[i].findIndex(
          (art, j) => art.setKey !== selected[next][j].setKey
        )
        if (slot < 0) throw new Error('No distinct set swap available')
        const swapped = selected.map((arts) => [...arts])
        ;[swapped[i][slot], swapped[next][slot]] = [
          swapped[next][slot],
          swapped[i][slot],
        ]
        builds.push(swapped)
      }
      for (const arts of builds) {
        const overrides = Object.fromEntries(
          ids.map((id, i) => [id, { art: arts[i] }])
        )
        const values = Object.assign(
          {},
          ...ids.map((id, i) => artifactInputValues(id, arts[i]))
        )
        const concrete = targets.map(({ teamCharId, customTarget }) => {
          const member = db.teamChars.get(teamCharId)!
          const calc = getTeamDataCalc(
            db,
            'team_77',
            db.gender,
            teamCharId,
            0,
            overrides
          )![member.key]!.target
          const index = member.customMultiTargets.findIndex(
            (target) => target.name === customTarget
          )
          return calc.get(calc.data[0].display!['custom'][index]).value
        })
        const actual = evaluateDependencyGraph(graph, values)
        actual.forEach((value, i) => expect(value).toBeCloseTo(concrete[i], 7))
      }
    })
  }
)
