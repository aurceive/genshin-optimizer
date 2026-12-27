import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { compileTargets } from '@genshin-optimizer/gi/team-solver'
import { forEachNodes } from '@genshin-optimizer/gi/wr'
import {
  artifactInputs,
  compileUpgradeTarget,
  type UpgradeTarget,
} from './compile'
import { compileUpgradeOffThread } from './compileUpgradeOffThread'
import { evaluateCurrentTeamTarget } from './currentTarget'
import { hostedTeamWorker, teamFixture } from './fixture.test-util'

const expression = '2 * [Mitya: dmg] + [Odette: dmg] * [Sucrose: dmg] / 1000'

/** The values for a member's artifacts. */
function evaluate(
  { nodes }: UpgradeTarget,
  { db, ids }: ReturnType<typeof teamFixture>,
  member: number,
  artifacts: string[]
) {
  const keys = new Set<string>()
  forEachNodes(
    nodes,
    (node) => {
      if (node.operation === 'read') keys.add(node.path[1])
    },
    () => {}
  )
  const index = new Map([...keys].map((key, i) => [key, i]))
  const inputs = new Float64Array(keys.size)
  for (const id of artifacts)
    for (const [key, value] of artifactInputs(ids[member], db.arts.get(id)!)) {
      // by the plain keys, unlike those of a whole team
      const i = index.get(JSON.parse(key)[2])
      if (i !== undefined) inputs[i] += value
    }
  return compileTargets(nodes, index)(inputs)
}

it('reads the artifacts of one member and keeps the builds of the others', () => {
  const fixture = teamFixture()
  const { db, ids, teamId } = fixture
  const worn = (member: number) =>
    allArtifactSlotKeys.map(
      (slot) =>
        db.arts.values.find(
          ({ location, slotKey }) =>
            slotKey === slot && location === db.teamChars.get(ids[member])!.key
        )!.id
    )
  // members other than the first differ from what is worn by all in the fixture
  db.arts.set(worn(1)[4], { mainStatKey: 'critDMG_' })
  const crown = db.arts.new({
    ...db.arts.get(worn(0)[4])!,
    mainStatKey: 'critDMG_',
    location: '',
  })
  for (const spec of [
    { expression },
    { teamCharId: ids[1], customTarget: 'dmg' },
  ] as TeamTargetSpec[])
    ids.forEach((id, member) => {
      const target = compileUpgradeTarget(db, teamId, id, spec)
      expect(target.minima).toEqual([])
      const builds = [worn(member), [...worn(member).slice(0, 4), crown]]
      for (const build of builds) {
        const assignment = Object.fromEntries(
          ids.map((id, i) => [id, i === member ? build : worn(i)])
        )
        const expected = evaluateCurrentTeamTarget(db, teamId, spec, assignment)
        expect(
          evaluate(target, fixture, member, build)[0] / expected
        ).toBeCloseTo(1, 9)
      }
    })
})

it('has the minimum stats of that member only', () => {
  const fixture = teamFixture()
  const { db, ids, teamId, target } = fixture
  ids.slice(0, 2).forEach((id, i) => {
    db.optConfigs.set(db.teamChars.get(id)!.optConfigId, {
      statFilters: {
        [JSON.stringify(['basic', 'enerRech_'])]: [
          { value: 110 + i, disabled: false },
        ],
      },
    })
  })
  const { nodes, minima } = compileUpgradeTarget(db, teamId, ids[0], target)
  expect(nodes).toHaveLength(2)
  expect(minima).toEqual([1.1])
  // the minima of the team come before those of the member
  const limited = compileUpgradeTarget(db, teamId, ids[0], target, [
    { target: { expression }, minimum: 5 },
  ])
  expect(limited.nodes).toHaveLength(3)
  expect(limited.nodes[2]).toEqual(nodes[1])
  expect(limited.minima).toEqual([5, 1.1])
})

it('compiles in a worker, or says what is wrong', async () => {
  const { db, ids, teamId } = teamFixture()
  const compile = (target: TeamTargetSpec) =>
    new Promise<UpgradeTarget>((resolve, reject) =>
      compileUpgradeOffThread(db, teamId, ids[0], target, {
        onDone: resolve,
        onError: (message) => reject(new Error(message)),
        createWorker: () => hostedTeamWorker(),
      })
    )
  expect((await compile({ expression })).nodes).toEqual(
    compileUpgradeTarget(db, teamId, ids[0], { expression }).nodes
  )
  await expect(compile({ expression: '[Mitya: gone]' })).rejects.toThrow('gone')
})
