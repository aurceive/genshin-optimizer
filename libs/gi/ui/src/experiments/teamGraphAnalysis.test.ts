import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import {
  constant,
  dataObjForArtifact,
  mergeData,
} from '@genshin-optimizer/gi/wr'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { createTeamCandidateEvaluator } from './teamCandidate'
import type { TeamDependencyGraph } from './teamDependencyGraph'
import {
  artifactInputKey,
  artifactInputValues,
  evaluateDependencyGraph,
  extractTeamDependencyGraph,
} from './teamDependencyGraph'
import {
  collectRootDependencies,
  createLocalConstraintProbe,
} from './teamGraphAnalysis'

it('probes local constraints without assuming other member values', () => {
  const local = artifactInputKey('a', 'art', 'critRate')
  const other = artifactInputKey('b', 'art', 'critRate')
  const graph: TeamDependencyGraph = {
    nodes: [
      { operation: 'dynamic', operands: [], path: ['dyn', local] },
      { operation: 'dynamic', operands: [], path: ['dyn', other] },
      { operation: 'add', operands: [0, 1] },
      { operation: 'missing', operands: [], path: ['unknown'] },
    ],
    roots: [0, 2, 3],
    dynamicKeys: [local, other],
    unresolvedReads: [['unknown']],
  }
  expect(createLocalConstraintProbe(graph, 0, 'a')({ [local]: 0.75 })).toBe(
    0.75
  )
  expect(() => createLocalConstraintProbe(graph, 1, 'a')).toThrow('not local')
  expect(() => createLocalConstraintProbe(graph, 2, 'a')).toThrow('unresolved')
  expect(() => createLocalConstraintProbe(graph, 3, 'a')).toThrow(
    'Invalid graph root'
  )
})

it('collects dependencies separately for each root, including lookup branches', () => {
  const graph: TeamDependencyGraph = {
    nodes: [
      { operation: 'dynamic', operands: [], path: ['dyn', 'a'] },
      { operation: 'dynamic', operands: [], path: ['dyn', 'b'] },
      { operation: 'missing', operands: [], path: ['conditional', 'missing'] },
      { operation: 'lookup', operands: [0], table: { first: 1, second: 2 } },
      { operation: 'add', operands: [0, 0] },
      { operation: 'match', operands: [2, 0, 1, 0] },
      { operation: 'add', operands: [3, 5] },
    ],
    roots: [3, 4, 5, 6],
    dynamicKeys: ['a', 'b'],
    unresolvedReads: [['conditional', 'missing']],
  }
  expect(collectRootDependencies(graph)).toEqual([
    {
      dynamicKeys: ['a', 'b'],
      nanComparisonReads: [],
      unresolvedReads: [['conditional', 'missing']],
    },
    { dynamicKeys: ['a'], nanComparisonReads: [], unresolvedReads: [] },
    {
      dynamicKeys: ['a', 'b'],
      nanComparisonReads: [['conditional', 'missing']],
      unresolvedReads: [],
    },
    {
      dynamicKeys: ['a', 'b'],
      nanComparisonReads: [['conditional', 'missing']],
      unresolvedReads: [['conditional', 'missing']],
    },
  ])
})

it('rejects malformed or cyclic graphs', () => {
  const graph: TeamDependencyGraph = {
    nodes: [{ operation: 'add', operands: [0] }],
    roots: [0],
    dynamicKeys: [],
    unresolvedReads: [],
  }
  expect(() => collectRootDependencies(graph)).toThrow('Cyclic graph')
  graph.nodes[0].operands = [1]
  expect(() => collectRootDependencies(graph)).toThrow('Missing graph node')
})

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private team baseline',
  () => {
    it('reports the possible dependencies of each real target', () => {
      const input = readFileSync(process.env['GO_TEAM_BASELINE_EXPORT']!)
      expect(createHash('sha256').update(input).digest('hex')).toBe(
        '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
      )
      const db = new ArtCharDatabase(1, new SandboxStorage({}))
      const imported = db.importGOOD(
        JSON.parse(input.toString('utf8')),
        false,
        false,
        true
      )
      expect(
        imported.characters.invalid.length +
          imported.weapons.invalid.length +
          imported.artifacts.invalid.length
      ).toBe(0)
      const team = db.teams.get('team_77')!
      const ids = team.loadoutData.map((loadout) => loadout!.teamCharId)
      const find = (key: string) => {
        const id = ids.find((id) => db.teamChars.get(id)?.key === key)
        if (!id) throw new Error(`Missing team member ${key}`)
        return id
      }
      const targets = [
        { teamCharId: find('Mitya'), customTarget: 'DMG*ERM' },
        { teamCharId: find('Valeriy'), customTarget: 'Fav prob' },
      ]
      const graph = extractTeamDependencyGraph(db, 'team_77', targets, {
        allowUnresolvedReads: true,
      })
      const dependencies = collectRootDependencies(graph)
      expect(dependencies[0].dynamicKeys).toContain(
        artifactInputKey(find('Sucrose'), 'art', 'eleMas')
      )
      const inputs: Record<string, number> = Object.assign(
        {},
        ...team.loadoutData.map((loadout) => {
          if (!loadout) throw new Error('Missing loadout')
          const artifacts = db.teams.getLoadoutArtifacts(loadout)
          return artifactInputValues(
            loadout.teamCharId,
            allArtifactSlotKeys.map((slot) => {
              const art = artifacts[slot]
              if (!art) throw new Error(`Missing ${slot}`)
              return art
            })
          )
        })
      )
      const original = evaluateDependencyGraph(graph, inputs)
      const localFav = createLocalConstraintProbe(graph, 1, find('Valeriy'))
      const valeriyLoadout = team.loadoutData.find(
        (loadout) => loadout?.teamCharId === find('Valeriy')
      )
      if (!valeriyLoadout) throw new Error('Missing Valeriy loadout')
      const valeriyArts = db.teams.getLoadoutArtifacts(valeriyLoadout)
      expect(
        localFav(
          artifactInputValues(
            find('Valeriy'),
            allArtifactSlotKeys.map((slot) => {
              const art = valeriyArts[slot]
              if (!art) throw new Error(`Missing ${slot}`)
              return art
            })
          )
        )
      ).toBe(original[1])
      const domain = createTeamCandidateEvaluator(db, 'team_77', targets[0], [
        { target: targets[1], minimum: 0.9397 },
      ]).domains[find('Valeriy')]
      const slot = allArtifactSlotKeys[0]
      const sample = domain[slot].slice(0, 8)
      expect(sample).toHaveLength(8)
      for (const candidate of sample) {
        const artifacts = allArtifactSlotKeys.map((key) => {
          const art = key === slot ? candidate : valeriyArts[key]
          if (!art) throw new Error(`Missing ${key}`)
          return art
        })
        const art = mergeData(artifacts.map(dataObjForArtifact))
        const member = db.teamChars.get(find('Valeriy'))!
        const calc = getTeamDataCalc(
          db,
          'team_77',
          db.gender,
          find('Valeriy'),
          0,
          {
            [find('Valeriy')]: { art },
          }
        )![member.key]!.target
        const index = member.customMultiTargets.findIndex(
          ({ name }) => name === 'Fav prob'
        )
        expect(
          localFav(artifactInputValues(find('Valeriy'), artifacts))
        ).toBeCloseTo(
          calc.get(calc.data[0].display!['custom'][index]).value,
          12
        )
      }
      const sucroseEm = artifactInputKey(find('Sucrose'), 'art', 'eleMas')
      const emSlice = [0, 100, 200].map((delta) =>
        evaluateDependencyGraph(graph, {
          ...inputs,
          [sucroseEm]: inputs[sucroseEm] + delta,
        })
      )
      expect(emSlice[1][0]).toBeGreaterThan(emSlice[0][0])
      expect(emSlice[2][0]).toBeGreaterThan(emSlice[1][0])
      expect(emSlice.map((result) => result[1])).toEqual([
        original[1],
        original[1],
        original[1],
      ])
      const sucroseLoadout = team.loadoutData.find(
        (loadout) => loadout?.teamCharId === find('Sucrose')
      )
      if (!sucroseLoadout) throw new Error('Missing Sucrose loadout')
      const sucroseArts = db.teams.getLoadoutArtifacts(sucroseLoadout)
      for (const [i, delta] of [0, 100, 200].entries()) {
        const art = mergeData([
          ...allArtifactSlotKeys.map((slot) => {
            const artifact = sucroseArts[slot]
            if (!artifact) throw new Error(`Missing ${slot}`)
            return dataObjForArtifact(artifact)
          }),
          { art: { eleMas: constant(delta) } },
        ])
        for (const [j, target] of targets.entries()) {
          const member = db.teamChars.get(target.teamCharId)!
          const calc = getTeamDataCalc(
            db,
            'team_77',
            db.gender,
            target.teamCharId,
            0,
            { [find('Sucrose')]: { art } }
          )![member.key]!.target
          const index = member.customMultiTargets.findIndex(
            ({ name }) => name === target.customTarget
          )
          expect(emSlice[i][j]).toBeCloseTo(
            calc.get(calc.data[0].display!['custom'][index]).value,
            7
          )
        }
      }
      console.log('Sucrose EM slice:', JSON.stringify(emSlice))
      for (const [i, result] of dependencies.entries()) {
        const used = new Set(result.dynamicKeys)
        const changed = Object.fromEntries(
          Object.entries(inputs).map(([key, value]) => [
            key,
            used.has(key) ? value : value + 1,
          ])
        )
        expect(evaluateDependencyGraph(graph, changed)[i]).toBe(original[i])
        const byMember = ids.map((id) => ({
          character: db.teamChars.get(id)!.key,
          stats: result.dynamicKeys
            .filter((key) => JSON.parse(key)[0] === id)
            .map((key) => JSON.parse(key).slice(1)),
        }))
        console.log(
          `target ${i}:`,
          JSON.stringify({
            byMember,
            nanComparisonReads: result.nanComparisonReads,
            unresolvedReads: result.unresolvedReads,
          })
        )
      }
    })
  }
)
