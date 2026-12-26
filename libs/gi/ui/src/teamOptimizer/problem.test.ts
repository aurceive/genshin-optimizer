import type { ArtifactSetKey } from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type {
  ArtCharDatabase,
  CustomTarget,
  ExpressionUnit,
} from '@genshin-optimizer/gi/db'
import { validateCustomMultiTarget } from '@genshin-optimizer/gi/db'
import type { TeamProblem } from '@genshin-optimizer/gi/team-solver'
import { optimize, precompute } from '@genshin-optimizer/gi/wr'
import { evaluateCurrentTeamTarget } from './currentTarget'
import { createTeamEvaluator, type TeamAssignment } from './evaluator'
import { evaluateTeamExpression, parseTeamExpression } from './expression'
import { hostedWorker, teamFixture } from './fixture.test-util'
import { createTeamProblem, TeamTargetValueError } from './problem'
import {
  exportSearchDatabase,
  searchTeam,
  type TeamSearchProgress,
} from './searchTeam'

const sum = {
  expression: '[Mitya: dmg] + 2 * [Odette: dmg] * [Sucrose: dmg]',
}

/** Spare artifacts of several sets with all kinds of stats. */
function addArtifacts(db: ArtCharDatabase, perSlot: number) {
  const sets: ArtifactSetKey[] = [
    'WanderersTroupe',
    'NoblesseOblige',
    'EmblemOfSeveredFate',
  ]
  const mains = {
    flower: ['hp'],
    plume: ['atk'],
    sands: ['atk_', 'eleMas', 'enerRech_'],
    goblet: ['atk_', 'hydro_dmg_', 'electro_dmg_'],
    circlet: ['critRate_', 'critDMG_', 'eleMas'],
  } as const
  const substats = ['critRate_', 'critDMG_', 'eleMas', 'atk_', 'hp_'] as const
  for (const slotKey of allArtifactSlotKeys)
    for (let i = 0; i < perSlot; i++) {
      const mainStatKey = mains[slotKey][i % mains[slotKey].length]
      db.arts.new({
        setKey: sets[i % sets.length],
        slotKey,
        rarity: 5,
        level: 20,
        mainStatKey,
        substats: substats
          .filter((key) => key !== mainStatKey)
          .slice(i % 2, (i % 2) + 3)
          .map((key, k) => ({
            key,
            value: key === 'eleMas' ? 16 + 3 * i : 4 + ((i + k) % 5),
          })),
        location: '',
        lock: false,
      })
    }
}

function valuesOf(problem: TeamProblem, team: string[][]) {
  const index = new Map(problem.inputs.map(({ key }, i) => [key, `${i}`]))
  const values: Record<string, number> = {}
  team.forEach((ids, m) => {
    ids.forEach((id, slot) => {
      const artifact = problem.members[m].slots[slot].find((a) => a.id === id)!
      for (const [input, value] of artifact.values)
        values[input] = (values[input] ?? 0) + value
    })
  })
  const compute = precompute(
    optimize(problem.targets as never, {}),
    {},
    ({ path }) => index.get(path[1])!,
    1
  )
  return compute([{ values }] as const)
}

it('has the values of the calculator for any artifacts', () => {
  const { db, ids, teamId } = teamFixture()
  addArtifacts(db, 6)
  const constraint = { teamCharId: ids[1], customTarget: 'dmg' }
  const { problem, evaluator } = createTeamProblem(db, teamId, sum, [
    { target: constraint, minimum: 1e9 },
  ])
  expect(problem.members[0].slots.map((slot) => slot.length)).toEqual(
    allArtifactSlotKeys.map(() => 10)
  )
  for (let sample = 0; sample < 12; sample++) {
    const assignment: TeamAssignment = Object.fromEntries(
      ids.map((id, m) => [
        id,
        allArtifactSlotKeys.map(
          (slot, s) =>
            evaluator.domains[id][slot][(3 * m + sample * (s + 1)) % 10].id
        ),
      ])
    )
    const exact = evaluator.evaluate(assignment, true)
    const team = ids.map((id) => assignment[id])
    const [objective, minimum] = valuesOf(problem, team)
    expect(objective / exact.objective).toBeCloseTo(1, 12)
    expect(minimum / exact.constraints[0]).toBeCloseTo(1, 12)
  }
})

it('raises the main stats of the whole team to the assumed level', () => {
  const { db, ids, teamId } = teamFixture()
  const constraint = { teamCharId: ids[1], customTarget: 'dmg' }
  const create = (assumedLevel?: number) =>
    createTeamProblem(
      db,
      teamId,
      sum,
      [{ target: constraint, minimum: 1e9 }],
      assumedLevel
    )
  const leveled = create()
  const assignment = leveled.evaluator.initial
  const team = ids.map((id) => assignment[id])
  const full = leveled.evaluator.evaluate(assignment)
  db.teams.set(teamId, {
    teamOptimize: {
      constraints: [],
      artifactFilters: { ...db.teams.getArtifactFilters(teamId), levelLow: 0 },
    },
  })
  for (const id of team.flat()) db.arts.set(id, { level: 0 })

  const low = create().evaluator.evaluate(assignment)
  expect(low.objective).toBeLessThan(full.objective)
  const { problem, evaluator } = create(20)
  expect(evaluator.evaluate(assignment)).toEqual(full)
  const [objective, minimum] = valuesOf(problem, team)
  expect(objective / full.objective).toBeCloseTo(1, 12)
  expect(minimum / full.constraints[0]).toBeCloseTo(1, 12)
  // the same for the builds in use
  const current = (level?: number) =>
    evaluateCurrentTeamTarget(db, teamId, sum, undefined, level)
  expect(current()).toBeCloseTo(low.objective, 6)
  expect(current(20)).toBeCloseTo(full.objective, 6)
  // no artifact goes above the most that its rarity allows
  for (const id of team.flat()) db.arts.set(id, { rarity: 4 })
  expect(current(20)).toBeCloseTo(current(16), 9)
  expect(current(12)).toBeLessThan(current(16))
})

it('takes the rules of the members with set filters', () => {
  const { db, ids, teamId, target } = teamFixture()
  db.optConfigs.set(db.teamChars.get(ids[0])!.optConfigId, {
    artSetExclusion: { WanderersTroupe: [2], rainbow: [2, 4] },
  })
  const { problem } = createTeamProblem(db, teamId, target, [])
  expect(problem.members.map(({ rules }) => rules)).toEqual([
    { sets: { WanderersTroupe: [0, 1, 4, 5] }, rainbow: [0, 1] },
    undefined,
    undefined,
    undefined,
  ])
})

it('makes every member reach its own minimum stats', () => {
  const { db, ids, teamId, target } = teamFixture()
  addArtifacts(db, 6)
  const setMinimums = (statFilters: Record<string, number>) =>
    db.optConfigs.set(db.teamChars.get(ids[1])!.optConfigId, {
      statFilters: Object.fromEntries(
        Object.entries(statFilters).map(([stat, value]) => [
          JSON.stringify(['basic', stat]),
          [
            { value, disabled: false },
            { value: 1e9, disabled: true },
          ],
        ])
      ),
    })
  const constraints = [{ target, minimum: 1 }]
  setMinimums({ enerRech_: 200, hp: 100 })
  const { problem, evaluator, verify } = createTeamProblem(
    db,
    teamId,
    target,
    constraints
  )
  // in the units of the formulas, without what every team reaches
  expect(problem.minima).toEqual([2])
  const team = ids.map((id, m) =>
    allArtifactSlotKeys.map((slot) => evaluator.domains[id][slot][m].id)
  )
  const { constraints: values } = verify(team)!
  const stats = evaluator.evaluate(
    Object.fromEntries(ids.map((id, i) => [id, team[i]]))
  )
  expect(stats.stats).toHaveLength(2)
  expect(values).toEqual([stats.stats[0]])
  expect(valuesOf(problem, team)[1]).toBeCloseTo(values[0], 12)
})

it('refuses a target without a value', () => {
  const { db, teamId } = teamFixture()
  const target = { expression: '[Mitya: dmg] / 0' }
  expect(() => createTeamProblem(db, teamId, target, [])).toThrow(
    TeamTargetValueError
  )
})

it('searches the team as it was at the start', async () => {
  const { db, teamId } = teamFixture()
  addArtifacts(db, 6)
  // members that want the same few artifacts would take long to settle
  const sum = { expression: '[Mitya: dmg] + 2 * [Odette: dmg]' }
  const search = async (onEvent?: () => void) => {
    const events: TeamSearchProgress[] = []
    for await (const event of searchTeam(
      exportSearchDatabase(db),
      teamId,
      { objective: sum, constraints: [] },
      { createWorker: hostedWorker }
    )) {
      events.push(event)
      onEvent?.()
    }
    return events
  }
  const events = await search()
  const { status, best } = events.at(-1)!
  expect(status).toBe('proven')
  const { evaluator } = createTeamProblem(db, teamId, sum, [])
  expect(evaluator.check(best!.assignment)).toEqual([])
  expect(evaluator.evaluate(best!.assignment)).toMatchObject(best!.value)
  expect(best!.value.objective).toBeGreaterThan(
    evaluator.evaluate(evaluator.initial).objective
  )

  // the inventory changes while the search is running
  const used = Object.values(best!.assignment).flat()
  const again = await search(() => {
    for (const id of used) db.arts.remove(id)
  })
  // which of several equal teams is found depends on the timing of the threads
  expect(again.at(-1)).toMatchObject({ status, best: { value: best!.value } })
})

it('finds a team for an empty target, which is always 0', async () => {
  const { db, teamId, target } = teamFixture()
  addArtifacts(db, 6)
  const search = async (minimum: number) => {
    let last: TeamSearchProgress | undefined
    for await (const event of searchTeam(
      exportSearchDatabase(db),
      teamId,
      {
        objective: { expression: '' },
        constraints: [
          { target, minimum: 1 },
          { target: { expression: ' ' }, minimum },
        ],
      },
      { createWorker: hostedWorker }
    ))
      last = event
    return last!
  }
  const { status, best } = await search(0)
  expect(status).toBe('proven')
  expect(best!.value.objective).toBe(0)
  // no team reaches a minimum above it
  expect((await search(1)).best).toBeUndefined()
})

it('plots the objective against another target', async () => {
  const { db, ids, teamId } = teamFixture()
  addArtifacts(db, 6)
  const objective = { teamCharId: ids[0], customTarget: 'dmg' }
  // the artifacts that Mitya wants are worth something to Odette as well
  const plot = { teamCharId: ids[1], customTarget: 'dmg' }
  const constraints = [{ target: objective, minimum: 1 }]
  const events: TeamSearchProgress[] = []
  for await (const event of searchTeam(
    exportSearchDatabase(db),
    teamId,
    { objective, constraints, plot },
    { createWorker: hostedWorker }
  ))
    events.push(event)
  const { status, best, curve } = events.at(-1)!
  expect(status).toBe('proven')
  expect(curve).toMatchObject({ done: 16, total: 16, maximumProven: true })
  const { points } = curve!
  expect(points.length).toBeGreaterThan(2)
  expect(points[0].value.objective).toBeCloseTo(best!.value.objective, 6)
  const { evaluator } = createTeamProblem(db, teamId, objective, [
    ...constraints,
    { target: plot, minimum: 0 },
  ])
  for (const { assignment, value, stat, proven } of points) {
    expect(proven).toBe(true)
    expect(evaluator.check(assignment)).toEqual([])
    const exact = evaluator.evaluate(assignment)
    expect(value).toEqual({
      objective: exact.objective,
      constraints: [exact.constraints[0]],
    })
    expect(stat).toBe(exact.constraints[1])
  }
}, 60_000)

it('takes an energy recharge goal as a minimum, a steep factor or a price', async () => {
  const { db, ids, teamId } = teamFixture()
  addArtifacts(db, 6)
  const [id] = ids
  const goal = 1.6
  const [dmg] = db.teamChars.get(id)!.customMultiTargets
  const [damage] = dmg.targets
  const er: CustomTarget = { ...damage, path: ['basic', 'enerRech_'] }
  const operation = (
    operation: 'multiplication' | 'division'
  ): ExpressionUnit => ({
    type: 'operation',
    operation,
  })
  const tail: ExpressionUnit = { type: 'enclosing', part: 'tail' }
  const sq: ExpressionUnit = { type: 'function', name: 'sq' }
  const x: ExpressionUnit = { type: 'function', name: 'x' }
  db.teamChars.set(id, {
    customMultiTargets: [
      dmg,
      { name: 'er', description: undefined, targets: [er] },
      {
        // u^64 / (u^64 + 1), where u = er / goal
        name: 'soft',
        description: undefined,
        targets: [],
        functions: [
          {
            name: 'sq',
            args: [{ name: 'x' }],
            expression: [x, operation('multiplication'), x],
          },
        ],
        expression: [
          { type: 'enclosing', part: 'head', operation: 'sum_fraction' },
          ...Array<ExpressionUnit>(6).fill(sq),
          { type: 'target', target: er },
          operation('division'),
          { type: 'constant', value: goal },
          ...Array<ExpressionUnit>(6).fill(tail),
          { type: 'enclosing', part: 'comma' },
          { type: 'constant', value: 1 },
          tail,
        ],
      },
    ],
  })
  const priced = validateCustomMultiTarget({
    name: 'priced',
    expression: [
      { type: 'enclosing', part: 'head', operation: 'soft_goal' },
      { type: 'target', target: er },
      { type: 'enclosing', part: 'comma' },
      { type: 'constant', value: goal },
      tail,
    ],
  })!
  db.teamChars.set(id, ({ customMultiTargets }) => ({
    customMultiTargets: [...customMultiTargets, priced],
  }))
  const { evaluate } = createTeamEvaluator(
    db,
    teamId,
    { teamCharId: id, customTarget: 'dmg' },
    [{ target: { teamCharId: id, customTarget: 'er' }, minimum: 0 }]
  )
  async function search(expression: string) {
    let last: TeamSearchProgress | undefined
    for await (const progress of searchTeam(
      exportSearchDatabase(db),
      teamId,
      { objective: { expression }, constraints: [] },
      { threads: 1, createWorker: hostedWorker }
    ))
      last = progress
    expect(last?.status).toBe('proven')
    const { objective, constraints } = evaluate(last!.best!.assignment)
    return { dmg: objective, er: constraints[0] }
  }
  const free = await search('[Mitya: dmg]')
  expect(free.er).toBeLessThan(goal)
  const soft = await search('[Mitya: dmg] * [Mitya: soft]')
  const best = await search('[Mitya: dmg] * [Mitya: priced]')
  db.optConfigs.set(db.teamChars.get(id)!.optConfigId, {
    statFilters: {
      [JSON.stringify(er.path)]: [{ value: goal * 100, disabled: false }],
    },
  })
  const hard = await search('[Mitya: dmg]')
  expect(hard.er).toBeGreaterThanOrEqual(goal)
  // no team that reaches the goal does more damage
  expect(soft.er).toBeGreaterThanOrEqual(goal)
  expect(hard.dmg).toBeGreaterThanOrEqual(soft.dmg * (1 - 1e-9))
  // with a price on both sides neither ignoring the goal nor holding it is better
  const score = ({ dmg, er }: typeof best) =>
    dmg *
    evaluateTeamExpression(
      parseTeamExpression(`soft_goal(${er}, ${goal})`),
      () => Number.NaN
    )
  for (const other of [free, hard])
    expect(score(best)).toBeGreaterThanOrEqual(score(other) * (1 - 1e-9))
})
