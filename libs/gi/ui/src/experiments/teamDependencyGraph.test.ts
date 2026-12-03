import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ICachedArtifact } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { computeUIData } from '@genshin-optimizer/gi/uidata'
import {
  compareEq,
  constant,
  customRead,
  data,
  dynRead,
  input,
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

  it('preserves WR NaN equality semantics without masking other missing uses', () => {
    const missing = customRead(['missing'])
    const comparison = compareEq(missing, dynRead('x'), 7, 3)
    const graph = extractDependencyGraph(
      [{ node: comparison, layers: [] }],
      new Set(['x'])
    )
    expect(graph.nanComparisonReads).toEqual([['missing']])
    expect(graph.unresolvedReads).toEqual([])
    expect(graph.nodes.some((node) => node.operation === 'missing')).toBe(true)
    expect(computeUIData([]).get(missing).value).toBeNaN()
    expect(computeUIData([]).get(compareEq(missing, 1, 7, 3)).value).toBe(3)
    const reads: string[][] = []
    expect(
      evaluateDependencyGraph(
        graph,
        { x: 1 },
        {
          onNaNComparisonRead: (path) => reads.push([...path]),
        }
      )
    ).toEqual([3])
    expect(reads).toEqual([['missing']])
    expect(() => evaluateDependencyGraph(graph, {})).toThrow('dynamic input')

    const mixed = sum(missing, comparison)
    expect(() =>
      extractDependencyGraph([{ node: mixed, layers: [] }], new Set(['x']))
    ).toThrow('Unresolved numeric reads')
    const mixedGraph = extractDependencyGraph(
      [{ node: mixed, layers: [] }],
      new Set(['x']),
      { allowUnresolvedReads: true }
    )
    expect(mixedGraph.nanComparisonReads).toEqual([['missing']])
    expect(mixedGraph.unresolvedReads).toEqual([['missing']])
    expect(() => evaluateDependencyGraph(mixedGraph, { x: 1 })).toThrow(
      'Unresolved numeric read'
    )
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
      const graph = extractTeamDependencyGraph(db, 'team_77', targets)
      expect(graph.dynamicKeys).toContain(
        artifactInputKey(find('Sucrose'), 'art', 'eleMas')
      )
      expect(graph.unresolvedReads).toEqual([])
      expect(graph.nanComparisonReads).toEqual(
        Array.from({ length: 5 }, () => ['flags', 'isHexerei'])
      )
      console.log(
        `team_77 graph: ${graph.nodes.length} nodes, ${graph.dynamicKeys.length} dynamic inputs, ${graph.nanComparisonReads.length} NaN comparison reads`
      )
      const parents = new Map<number, number[]>()
      graph.nodes.forEach((node, id) => {
        node.operands.forEach((child) => {
          const entries = parents.get(child) ?? []
          entries.push(id)
          parents.set(child, entries)
        })
      })
      const guardSettings = graph.nodes.flatMap((node, id) => {
        if (node.operation !== 'missing') return []
        const [comparisonId] = parents.get(id)!
        const [guardId] = parents.get(comparisonId)!
        const guard = graph.nodes[guardId]
        expect(guard.operation).toBe('match')
        expect(guard.operands[2]).toBe(comparisonId)
        const condition = graph.nodes[guard.operands[0]]
        expect(condition.path).toEqual([
          'conditional',
          'ADayCarvedFromRisingWinds',
          'set4',
        ])
        const fixed =
          condition.operation === 'read'
            ? graph.nodes[condition.operands[0]].value
            : condition.value
        const [gateId] = parents.get(guardId)!
        const gate = graph.nodes[gateId]
        expect(gate.operation).toBe('threshold')
        expect(gate.operands[2]).toBe(guardId)
        expect(graph.nodes[gate.operands[1]].value).toBe(4)
        const setRead = graph.nodes[gate.operands[0]]
        expect(setRead.path).toEqual(['artSet', 'ADayCarvedFromRisingWinds'])
        const dynamic = graph.nodes[setRead.operands[0]]
        expect(dynamic.operation).toBe('dynamic')
        const [memberId] = JSON.parse(dynamic.path![1])
        return [{ fixed, character: db.teamChars.get(memberId)?.key }]
      })
      expect(
        guardSettings.filter(({ fixed }) => fixed === undefined)
      ).toHaveLength(2)
      expect(guardSettings.filter(({ fixed }) => fixed === 'on')).toHaveLength(
        3
      )
      console.log('NaN read guards:', JSON.stringify(guardSettings))

      for (const { teamCharId } of targets) {
        const member = db.teamChars.get(teamCharId)!
        const calc = getTeamDataCalc(db, 'team_77', db.gender, teamCharId, 0)![
          member.key
        ]!.target
        expect(calc.get(input.flags.isHexerei).value).toBeNaN()
      }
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
      // These additional synthetic set assignments exercise the fixed "on"
      // condition at four pieces; they are not claims about the inventory.
      const syntheticSets = ids.map((_, i) =>
        selected.map((arts, j) =>
          i === j
            ? arts.map((art, k) =>
                k < 4
                  ? { ...art, setKey: 'ADayCarvedFromRisingWinds' as const }
                  : art
              )
            : arts
        )
      )
      let nanComparisonsReached = 0
      for (const [buildIndex, arts] of [
        ...builds,
        ...syntheticSets,
      ].entries()) {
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
        let reached = 0
        const actual = evaluateDependencyGraph(graph, values, {
          onNaNComparisonRead: () => {
            nanComparisonsReached++
            reached++
          },
        })
        actual.forEach((value, i) => expect(value).toBeCloseTo(concrete[i], 7))
        if (buildIndex >= builds.length && reached)
          console.log(
            `Synthetic four-piece probe for ${db.teamChars.get(ids[buildIndex - builds.length])?.key}: ${reached} NaN comparisons reached`
          )
      }
      expect(nanComparisonsReached).toBeGreaterThan(0)
    })
  }
)
