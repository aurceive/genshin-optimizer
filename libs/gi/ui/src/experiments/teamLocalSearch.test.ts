import {
  createLocalSearch,
  type LocalAssignment,
  type LocalSearchModel,
} from './teamLocalSearch'

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

/**
 * Two members, shared pools. Inputs: [x0, y0, a0, x1, y1, a1] (stats and
 * count of set A per member). Objective (x0 + 1)(y1 + 1) + 0.1 x1 y0 + 3 [a0
 * >= 4], constraint x1 + y1 >= floor. Member 0 must hold four pieces of A.
 */
function model(seed: number, floor: number) {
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
    (v[0] + 1) * (v[4] + 1) + 0.1 * v[3] * v[1] + (v[2] >= 4 ? 3 : 0)
  const m: LocalSearchModel = {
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
    dominance: {
      directions: Int8Array.from([1, 1, 1, 1, 1, 1]),
      group: (_, id) => sets.get(id)!,
    },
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
  it('finds the exact best member build', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { m, pools } = model(seed, 4)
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
          const s = { deficit: Math.max(0, (4 - sum) / 4), objective }
          if (
            !brute ||
            s.deficit < brute.deficit ||
            (s.deficit === brute.deficit && s.objective > brute.objective)
          )
            brute = s
        }
        const team: LocalAssignment = mi === 0 ? [[], other] : [other, []]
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
    const m: LocalSearchModel = {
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
})
