import { better, createLocalSearch } from './localSearch.js'
import { createTeamModel, type TeamModel } from './model.js'
import type { Team } from './problem.js'
import { randomProblem } from './randomProblem.test-util.js'
import { createStarts, runStart } from './starts.js'

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

/** What the local search does not look at. */
const unread = { targets: [], keys: [], memberOf: () => 0 }

/**
 * Two members, shared pools. Inputs: [x0, y0, a0, x1, y1, a1] (stats and
 * count of set A per member). Objective (x0 + 1)(y1 + 1) + 0.1 x1 y0 + 3 [a0
 * >= 4], constraint x1 + y1 >= floor. Member 0 must hold four pieces of A.
 */
function model(seed: number, floor: number, offset = 0) {
  const next = random(seed)
  const pools = [0, 1, 2, 3, 4].map((slot) =>
    [0, 1, 2].map((j) => `s${slot}_${j}`)
  )
  const stats = new Map(
    pools
      .flat()
      .map((id) => [id, [next() * 3, next() * 3, next() * 3, next() * 3]])
  )
  const sets = new Map(pools.flat().map((id) => [id, next() < 0.6 ? 'A' : 'B']))
  const f = (v: ArrayLike<number>) =>
    (v[0] + 1) * (v[4] + 1) + 0.1 * v[3] * v[1] + (v[2] >= 4 ? 3 : 0) + offset
  const m: TeamModel = {
    pools: [pools, pools],
    contribution: (member, _slot, id) => {
      const [p, q, r, s] = stats.get(id)!
      const v = new Float64Array(6)
      if (member === 0) v.set([p, q, sets.get(id) === 'A' ? 1 : 0], 0)
      else v.set([r, s, sets.get(id) === 'A' ? 1 : 0], 3)
      return v
    },
    set: (id) => sets.get(id)!,
    // member 0 needs four or five pieces of A
    setRules: (member) => ({
      allowed: (set) =>
        new Set(member === 0 && set === 'A' ? [4, 5] : [0, 1, 2, 3, 4, 5]),
      rainbow: new Set([0, 1, 2, 3, 4, 5]),
    }),
    setsAllowed: (member, list) =>
      member === 1 || list.filter((s) => s === 'A').length >= 4,
    evaluate: (v) => [f(v), v[3] + v[4]],
    // every input enters monotonically, so the corners enclose the outputs
    intervals: (lo, hi) => [f(lo), f(hi), lo[3] + lo[4], hi[3] + hi[4]],
    minima: [floor],
    inputCount: 6,
    countInputs: (member) => [
      { input: member ? 5 : 2, set: 'A', allowed: new Set([0, 1, 2, 3, 4, 5]) },
    ],
    directions: Int8Array.from([1, 1, 1, 1, 1, 1]),
    group: (_, id) => sets.get(id)!,
    thresholdCounts: false,
    ...unread,
  }
  return { m, pools, f }
}

function* builds(pools: string[][]): Generator<string[]> {
  const rec = function* (s: number, pick: string[]): Generator<string[]> {
    if (s === 5) return yield [...pick]
    for (const id of pools[s]) {
      pick[s] = id
      yield* rec(s + 1, pick)
    }
  }
  yield* rec(0, [])
}

describe('team local search', () => {
  it.each([
    [4, 0],
    [4, -1000],
    [1000, 0],
  ])('finds the exact best member build (floor %d, offset %d)', (floor, offset) => {
    for (let seed = 1; seed <= 20; seed++) {
      const { m, pools } = model(seed, floor, offset)
      const search = createLocalSearch(m)
      const other = pools.map((p) => p[2])
      // member 0 with member 1 fixed, and member 1 with member 0 fixed
      for (const mi of [0, 1]) {
        const exclude = new Set(other)
        let brute: { deficit: number; objective: number } | undefined
        for (const ids of builds(pools)) {
          if (ids.some((id) => exclude.has(id))) continue
          if (!m.setsAllowed(mi, ids.map(m.set))) continue
          const v = new Float64Array(6)
          const team = mi === 0 ? [ids, other] : [other, ids]
          team.forEach((list, j) =>
            list.forEach((id, slot) => {
              const c = m.contribution(j, slot, id)
              for (let k = 0; k < 6; k++) v[k] += c[k]
            })
          )
          const [objective, sum] = m.evaluate(v) as number[]
          const s = { deficit: Math.max(0, (floor - sum) / floor), objective }
          if (
            !brute ||
            s.deficit < brute.deficit ||
            (s.deficit === brute.deficit && s.objective > brute.objective)
          )
            brute = s
        }
        const team: Team = mi === 0 ? [[], other] : [other, []]
        const r = search.memberBest(team, mi, exclude)
        if (!brute) expect(r).toBeUndefined()
        else {
          expect(r!.score.deficit).toBeCloseTo(brute.deficit, 12)
          expect(r!.score.objective).toBeCloseTo(brute.objective, 12)
        }
      }
    }
  })

  it('kick and repair escapes a descent optimum', async () => {
    // slot 0 is shared: X suits both members, Y only member 0
    const value: Record<string, [number, number]> = {
      X: [10, 10],
      Y: [9, 0],
      Z: [0, 0],
    }
    const m: TeamModel = {
      pools: [0, 1].map((mi) =>
        [0, 1, 2, 3, 4].map((slot) =>
          slot ? [`m${mi}s${slot}`] : ['X', 'Y', 'Z']
        )
      ),
      contribution: (mi, _slot, id) => {
        const v = new Float64Array(2)
        v[mi] = value[id]?.[mi] ?? 0
        return v
      },
      set: () => 'A',
      setRules: () => ({
        allowed: () => new Set([0, 1, 2, 3, 4, 5]),
        rainbow: new Set([0, 1, 2, 3, 4, 5]),
      }),
      setsAllowed: () => true,
      evaluate: (v) => [v[0] + v[1]],
      intervals: (lo, hi) => [lo[0] + lo[1], hi[0] + hi[1]],
      minima: [],
      inputCount: 2,
      countInputs: () => [],
      directions: Int8Array.from([1, 1]),
      group: () => '',
      thresholdCounts: false,
      ...unread,
    }
    const search = createLocalSearch(m)
    const start = [0, 1].map((mi) =>
      [0, 1, 2, 3, 4].map((slot) => (slot ? `m${mi}s${slot}` : mi ? 'Z' : 'X'))
    )
    expect((await search.descend(start)).value.objective).toBe(10)
    const records: number[] = []
    const r = await search.run(start, {
      onRecord: (_, v) => records.push(v.objective),
    })
    expect(r!.value.objective).toBe(19)
    expect(r!.assign[0][0]).toBe('Y')
    expect(r!.assign[1][0]).toBe('X')
    expect(records).toEqual([10, 19])
  })

  it('repairs members that break their set rule and keeps teams valid', async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const { m, pools } = model(seed, 2)
      const search = createLocalSearch(m)
      // member 0 starts without a build; member 1 shares nothing
      const r = await search.run([undefined, pools.map((p) => p[0])])
      if (!r) continue
      const used = r.assign.flat()
      expect(new Set(used).size).toBe(used.length)
      expect(search.evaluateTeam(r.assign).deficit).toBeLessThan(
        Number.POSITIVE_INFINITY
      )
    }
  })

  it('ranks scores of any sign and size', () => {
    const at = (deficit: number, objective: number) => ({ deficit, objective })
    const inf = Number.POSITIVE_INFINITY
    expect(better(at(0, -5), at(0, -5))).toBe(false)
    expect(better(at(0, -4), at(0, -5))).toBe(true)
    expect(better(at(0, -5), at(0, -4))).toBe(false)
    expect(better(at(0, 0), at(0, 0))).toBe(false)
    expect(better(at(0, -inf), at(0, -inf))).toBe(false)
    expect(better(at(0, 1), at(0, -inf))).toBe(true)
    expect(better(at(3, 1), at(inf, -inf))).toBe(true)
    expect(better(at(inf, -inf), at(3, 1))).toBe(false)
    expect(better(at(0, 1), at(1e-14, 9))).toBe(true)
    // equal up to rounding: the objective decides
    expect(better(at(0.3, 2), at(0.1 + 0.2, 1))).toBe(true)
  })

  /** Members share all pools; input m is the only stat of member m. */
  function edgeModel(o: {
    members: number
    perSlot: number
    objective: (v: ArrayLike<number>) => number
    constraint?: { f: (v: ArrayLike<number>) => number; minimum: number }
    /** This member needs four pieces of R, which only item 0 of a slot is. */
    needsRare?: number
  }) {
    const next = random(7)
    const pools = [0, 1, 2, 3, 4].map((slot) =>
      Array.from({ length: o.perSlot }, (_, j) => `s${slot}_${j}`)
    )
    const stats = new Map(
      pools
        .flat()
        .map((id) => [
          id,
          Array.from({ length: o.members }, () => 1 + next() * 3),
        ])
    )
    const outputs = (v: ArrayLike<number>) => [
      o.objective(v),
      ...(o.constraint ? [o.constraint.f(v)] : []),
    ]
    const set = (id: string) =>
      o.needsRare !== undefined && id.endsWith('_0') ? 'R' : 'A'
    const any = new Set([0, 1, 2, 3, 4, 5])
    const m: TeamModel = {
      pools: Array.from({ length: o.members }, () => pools),
      contribution: (member, _slot, id) => {
        const v = new Float64Array(o.members)
        v[member] = stats.get(id)![member]
        return v
      },
      set,
      setRules: (member) =>
        member === o.needsRare
          ? {
              allowed: (key) => new Set(key === 'R' ? [0, 4, 5] : [0, 1]),
              rainbow: new Set([0, 1]),
            }
          : { allowed: () => any, rainbow: any },
      setsAllowed: (member, sets) =>
        member !== o.needsRare || sets.filter((key) => key === 'R').length >= 4,
      evaluate: outputs,
      // every output below is nondecreasing in every input
      intervals: (lo, hi) => {
        const high = outputs(hi)
        return outputs(lo).flatMap((value, i) => [value, high[i]])
      },
      minima: o.constraint ? [o.constraint.minimum] : [],
      inputCount: o.members,
      countInputs: () => [],
      directions: new Int8Array(o.members).fill(1),
      group: (_, id) => set(id),
      thresholdCounts: false,
      ...unread,
    }
    return { m, pools }
  }
  const total = (v: ArrayLike<number>) =>
    Array.from(v).reduce((sum, x) => sum + x, 0)
  const empty = (members: number) =>
    Array.from({ length: members }, () => undefined)

  it('does not slow down on negative objectives or unreachable constraints', async () => {
    const run = async (
      objective: (v: ArrayLike<number>) => number,
      constraint?: { f: (v: ArrayLike<number>) => number; minimum: number }
    ) => {
      const { m } = edgeModel({
        members: 4,
        perSlot: 12,
        objective,
        constraint,
      })
      const stats = { nodes: 0 }
      const r = await createLocalSearch(m).run(empty(4), { stats })
      return { ...r!, nodes: stats.nodes }
    }
    const plain = await run(total)
    const negative = await run((v) => total(v) - 1000)
    expect(negative.assign).toEqual(plain.assign)
    expect(negative.nodes).toBeLessThan(plain.nodes * 2)
    const unreachable = await run(total, { f: (v) => v[0], minimum: 100 })
    expect(unreachable.value.deficit).toBeGreaterThan(0)
    expect(unreachable.nodes).toBeLessThan(plain.nodes * 10)
  })

  it('builds the member with scarce pieces first when the others took them', async () => {
    const { m } = edgeModel({
      members: 4,
      perSlot: 12,
      objective: total,
      needsRare: 3,
    })
    const search = createLocalSearch(m)
    const r = await search.run(empty(4))
    expect(r).toBeDefined()
    expect(search.evaluateTeam(r!.assign).deficit).toBe(0)
  })

  it('repairs starts that share artifacts', async () => {
    const { m, pools } = edgeModel({
      members: 4,
      perSlot: 12,
      objective: total,
    })
    const build = (j: number) => pools.map((pool) => pool[j])
    const search = createLocalSearch(m)
    const start = [build(0), build(0), build(1), build(1)]
    expect(search.evaluateTeam(start).deficit).toBe(Number.POSITIVE_INFINITY)
    const r = await search.run(start)
    expect(new Set(r!.assign.flat()).size).toBe(20)
  })

  it('reports nothing when a slot has fewer pieces than members', async () => {
    const { m } = edgeModel({ members: 4, perSlot: 3, objective: total })
    expect(await createLocalSearch(m).run(empty(4))).toBeUndefined()
  })

  it('draws reproducible valid random teams', () => {
    const { m } = edgeModel({
      members: 4,
      perSlot: 12,
      objective: total,
      needsRare: 3,
    })
    const search = createLocalSearch(m)
    const teams = new Set<string>()
    for (let seed = 1; seed <= 20; seed++) {
      const team = search.randomStart(random(seed))
      expect(search.randomStart(random(seed))).toEqual(team)
      const built = team.flatMap((ids) => ids ?? [])
      expect(new Set(built).size).toBe(built.length)
      team.forEach((ids, mi) => {
        if (ids) expect(m.setsAllowed(mi, ids.map(m.set))).toBe(true)
      })
      teams.add(JSON.stringify(team))
    }
    expect(teams.size).toBe(20)
  })

  describe('starts', () => {
    async function runAll(m: TeamModel) {
      const search = createLocalSearch(m)
      const starts = createStarts()
      const ends: (number | undefined)[] = []
      let best: Team | undefined
      for (let seed = 0; !starts.done; seed++) {
        const value = await runStart(
          search,
          m.pools.length,
          seed,
          (team, value) => {
            starts.record(value)
            if (!value.deficit) best = team
          }
        )
        starts.finish(value)
        ends.push(value?.objective)
      }
      return { best, ends }
    }

    it('are reproducible and stop on agreement', async () => {
      const { m } = edgeModel({ members: 3, perSlot: 8, objective: total })
      const { best, ends } = await runAll(m)
      expect(best).toBeDefined()
      const top = Math.max(...ends.map((value) => value!))
      expect(ends.filter((value) => Math.abs(value! - top) < 1e-9).length).toBe(
        3
      )
      expect(await runAll(m)).toEqual({ best, ends })
    })

    it('find good teams without time for exact steps, also from a team', async () => {
      let compared = 0
      for (let seed = 0; seed < 20; seed++) {
        const { problem, teams } = randomProblem(seed, 3, 3)
        const m = createTeamModel({
          ...problem,
          targets: [problem.targets[0]],
          minima: [],
        })
        const search = createLocalSearch(m)
        const top = Math.max(...[...teams()].map(([objective]) => objective))
        if (!search.isQuick || !(top > 0)) continue
        const quick = await search.run([undefined, undefined, undefined], {
          stepMs: -1,
        })
        // members may take the last artifacts that others need
        if (!quick) continue
        compared++
        for (const from of [1, 2, 4]) {
          const found: Team[] = [quick.assign]
          const onRecord = (team: Team) => found.push(team)
          await runStart(search, 3, from, onRecord, quick.assign)
          for (const team of found) {
            const { deficit, objective } = search.evaluateTeam(team)
            expect(deficit).toBe(0)
            expect(objective).toBeLessThanOrEqual(top * (1 + 1e-9))
          }
        }
      }
      expect(compared).toBeGreaterThan(5)
    })

    it('give up when a minimum cannot be reached or no team exists', async () => {
      const unreachable = edgeModel({
        members: 2,
        perSlot: 4,
        objective: total,
        constraint: { f: (v) => v[0], minimum: 100 },
      })
      expect((await runAll(unreachable.m)).best).toBeUndefined()
      const scarce = edgeModel({ members: 4, perSlot: 3, objective: total })
      const { best, ends } = await runAll(scarce.m)
      expect(best).toBeUndefined()
      expect(ends.length).toBe(10)
    })
  })
})
