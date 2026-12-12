import type { OptNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  dynRead,
  frac,
  max,
  min,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { inputDirections } from './teamDominance'
import { createFrontSearch } from './teamFrontSearch'
import { compileIntervalTargets } from './teamIntervalBound'
import type { LocalAssignment, LocalSearchModel } from './teamLocalSearch'

function evaluate(node: OptNode, input: ReadonlyMap<string, number>): number {
  const ops = (node.operands as OptNode[]).map((n) => evaluate(n, input))
  switch (node.operation) {
    case 'const':
      return node.value
    case 'read':
      return input.get(node.path[1])!
    case 'add':
      return ops.reduce((a, b) => a + b, 0)
    case 'mul':
      return ops.reduce((a, b) => a * b, 1)
    case 'min':
      return Math.min(...ops)
    case 'max':
      return Math.max(...ops)
    case 'threshold':
      return ops[0] >= ops[1] ? ops[2] : ops[3]
    case 'sum_frac':
      return ops[0] / (ops[0] + ops[1])
    default:
      throw new Error('unsupported')
  }
}

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

const STATS = ['x', 'y', 'z']
const SETS = ['A', 'B', 'C', 'D', 'E', 'F']
/** Allowed counts as the set filter of the app can express them. */
const COUNTS = [
  [0, 1, 2, 3, 4, 5],
  [0, 1],
  [0, 1, 2, 3],
  [0, 1, 4, 5],
]

/** A random team with few artifacts, shared by all members. */
function randomTeam(seed: number, memberCount: number, perSlot: number) {
  const next = random(seed)
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]
  // the generator's low bits are poor; skip correlated first numbers
  for (let i = 0; i < 10; i++) next()
  const mixedSigns = next() < 0.4
  const key = (m: number, kind: string, name: string) =>
    JSON.stringify([m, kind, name])
  const keys = Array.from({ length: memberCount }, (_, m) => [
    ...STATS.map((name) => key(m, 'art', name)),
    ...SETS.slice(0, 2).map((name) => key(m, 'artSet', name)),
  ]).flat()
  const read = (name: string) => dynRead(name) as OptNode
  const number = (lo: number, hi: number) =>
    constant(lo + Math.floor(next() * (hi - lo + 1))) as OptNode
  const coefficient = () =>
    mixedSigns && next() < 0.3 ? number(-2, -1) : number(1, 3)

  /** Something that depends on one member only. */
  function own(m: number, depth: number): OptNode {
    const stat = () => read(key(m, 'art', pick(STATS)))
    const child = () => own(m, depth - 1)
    if (!depth) return sum(number(0, 3), prod(coefficient(), stat())) as OptNode
    switch (Math.floor(next() * 6)) {
      case 0:
        return sum(child(), child()) as OptNode
      case 1:
        return prod(child(), child()) as OptNode
      case 2:
        return min(child(), number(5, 20)) as OptNode
      case 3:
        return max(child(), child()) as OptNode
      case 4:
        return frac(sum(1, prod(stat(), stat())), number(3, 9)) as OptNode
      default:
        return sum(
          child(),
          threshold(
            read(key(m, 'artSet', pick(SETS.slice(0, 2)))),
            pick([2, 4]),
            coefficient(),
            0
          )
        ) as OptNode
    }
  }
  const members = Array.from({ length: memberCount }, (_, m) => m)
  /** A bonus for one member from the set of another. */
  const given = () =>
    threshold(
      read(key(pick(members), 'artSet', pick(SETS.slice(0, 2)))),
      pick([2, 4]),
      own(pick(members), 1),
      next() < 0.5 ? 0 : own(pick(members), 1)
    ) as OptNode
  const target = () =>
    sum(
      prod(...members.map((m) => own(m, 2))),
      ...members.map((m) => own(m, 1)),
      ...(next() < 0.5 ? [given()] : [])
    ) as OptNode
  const nodes = [target(), ...(next() < 0.6 ? [target()] : [])]

  const pools = [0, 1, 2, 3, 4].map((slot) =>
    Array.from({ length: perSlot }, (_, i) => `${slot}_${i}`)
  )
  const sets = new Map(pools.flat().map((id) => [id, pick(SETS)]))
  const stats = new Map(
    pools.flat().map((id) => [id, STATS.map(() => Math.floor(next() * 5))])
  )
  const rules = members.map(() => {
    if (next() < 0.35) return undefined
    const bySet = new Map(SETS.map((set) => [set, new Set(pick(COUNTS))]))
    return {
      allowed: (set: string) => bySet.get(set)!,
      rainbow: new Set(pick(COUNTS)),
    }
  })
  const free = new Set([0, 1, 2, 3, 4, 5])
  const keyIndex = new Map(keys.map((k, i) => [k, i]))
  const lo = new Float64Array(keys.length)
  const hi = Float64Array.from(keys, (k) =>
    JSON.parse(k)[1] === 'art' ? 20 : 5
  )
  const setRules = (m: number) =>
    rules[m] ?? { allowed: () => free, rainbow: free }
  const model: LocalSearchModel = {
    pools: members.map(() => pools),
    contribution: (m, _slot, id) => {
      const v = new Float64Array(keys.length)
      STATS.forEach((name, i) => {
        v[keyIndex.get(key(m, 'art', name))!] = stats.get(id)![i]
      })
      const count = keyIndex.get(key(m, 'artSet', sets.get(id)!))
      if (count !== undefined) v[count] = 1
      return v
    },
    set: (id) => sets.get(id)!,
    setRules,
    setsAllowed: (m, list) => {
      const counts = new Map<string, number>()
      for (const set of list) counts.set(set, (counts.get(set) ?? 0) + 1)
      const { allowed, rainbow } = setRules(m)
      return (
        [...counts].every(([set, n]) => allowed(set).has(n)) &&
        rainbow.has([...counts.values()].filter((n) => n === 1).length)
      )
    },
    evaluate: (v) =>
      nodes.map((node) =>
        evaluate(node, new Map(keys.map((k, i) => [k, v[i]])))
      ),
    intervals: compileIntervalTargets(nodes, keyIndex),
    minima: [],
    inputCount: keys.length,
    countInputs: (m) =>
      SETS.slice(0, 2).map((set) => ({
        input: keyIndex.get(key(m, 'artSet', set))!,
        set,
        allowed: setRules(m).allowed(set),
      })),
    thresholdCounts: true,
    dominance: {
      directions: inputDirections(nodes, keys, lo, hi),
      group: (m, id) => (rules[m] ? sets.get(id)! : ''),
    },
  }

  const builds = members.map((m) => {
    let list: string[][] = [[]]
    for (const pool of pools)
      list = list.flatMap((ids) => pool.map((id) => [...ids, id]))
    return list.filter((ids) => model.setsAllowed(m, ids.map(model.set)))
  })
  /** Values of every team without shared artifacts. */
  function* teams(m = 0, team: LocalAssignment = []): Generator<number[]> {
    if (m === memberCount) {
      yield valuesOf(team)
      return
    }
    for (const ids of builds[m])
      if (!team.some((other) => other.some((id, slot) => id === ids[slot])))
        yield* teams(m + 1, [...team, ids])
  }
  const compiled = compileIntervalTargets(nodes, keyIndex)
  function valuesOf(team: LocalAssignment): number[] {
    const v = new Float64Array(keys.length)
    team.forEach((ids, m) =>
      ids.forEach((id, slot) => {
        model.contribution(m, slot, id).forEach((x, k) => {
          v[k] += x
        })
      })
    )
    const out = compiled(v, v)
    return nodes.map((_, i) => out[2 * i])
  }
  return { model, nodes, keys, teams, valuesOf, next }
}

describe('front search', () => {
  it.each([
    [2, 2, 25],
    [2, 3, 60],
    [3, 3, 8],
  ])(
    'proves the best team of %d members with %d artifacts per slot',
    async (memberCount, perSlot, cases) => {
      let branches = 0
      let found = 0
      for (let seed = 1; seed <= cases; seed++) {
        // the test runner needs to hear from this thread
        await new Promise((resolve) => setTimeout(resolve, 0))
        const problem = randomTeam(seed * 7919, memberCount, perSlot)
        const { model, nodes, keys, teams, valuesOf, next } = problem
        // a minimum that some teams reach
        let values = [...teams()]
        if (nodes.length > 1 && values.length) {
          const minimum = values[Math.floor(next() * values.length)][1]
          model.minima = [minimum]
          values = values.filter(([, constraint]) => constraint >= minimum)
        }
        let best: number | undefined
        for (const [objective] of values)
          if (best === undefined || objective > best) best = objective

        // from nothing, from a weaker team and from the best one
        const weaker = values[Math.floor(next() * values.length)]?.[0]
        for (const start of new Set([undefined, weaker, best])) {
          let record = start
          const search = createFrontSearch(
            model,
            nodes,
            keys,
            (key) => JSON.parse(key)[0]
          )!
          for (const limit of search({
            record: () => record,
            onTeam: (team) => {
              expect(new Set(team.flat()).size).toBe(5 * memberCount)
              team.forEach((ids, m) => {
                expect(model.setsAllowed(m, ids.map(model.set))).toBe(true)
              })
              const [objective, constraint] = valuesOf(team)
              if (model.minima.length && constraint < model.minima[0]) return
              if (record === undefined || objective > record) record = objective
            },
          })) {
            if (limit === undefined) continue
            branches++
            // the limit holds for every team
            if (best !== undefined)
              expect(limit).toBeGreaterThanOrEqual(best - 1e-9 * Math.abs(best))
          }
          if (best === undefined) expect(record).toBeUndefined()
          else expect(record).toBeCloseTo(best, 6)
        }
        if (best !== undefined) found++
      }
      expect(found).toBeGreaterThan(cases / 3)
      // the search really had to settle shared artifacts
      expect(branches).toBeGreaterThan(0)
    },
    300_000
  )
})
