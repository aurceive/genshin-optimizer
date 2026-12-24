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
import { evaluate, random } from './formula.test-util.js'
import {
  type SetRules,
  setsAllowed,
  type Team,
  type TeamProblem,
} from './problem.js'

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
export function randomProblem(
  seed: number,
  memberCount: number,
  perSlot: number
) {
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
  const rules = members.map((): SetRules | undefined => {
    if (next() < 0.35) return undefined
    const sets = Object.fromEntries(SETS.map((set) => [set, pick(COUNTS)]))
    return { sets, rainbow: pick(COUNTS) }
  })
  const problem: TeamProblem = {
    targets: nodes,
    minima: [],
    inputs: keys.map((key) => {
      const [member, kind, name] = JSON.parse(key)
      return { key, member, ...(kind === 'artSet' && { set: name }) }
    }),
    members: members.map((m) => ({
      slots: pools.map((pool) =>
        pool.map((id) => ({
          id,
          set: sets.get(id)!,
          values: keys.flatMap((key, i): [number, number][] => {
            const [member, kind, name] = JSON.parse(key)
            if (member !== m) return []
            if (kind === 'art')
              return [[i, stats.get(id)![STATS.indexOf(name)]]]
            return name === sets.get(id) ? [[i, 1]] : []
          }),
        }))
      ),
      ...(rules[m] && { rules: rules[m] }),
    })),
  }

  const builds = members.map((m) => {
    let list: string[][] = [[]]
    for (const pool of pools)
      list = list.flatMap((ids) => pool.map((id) => [...ids, id]))
    return list.filter((ids) =>
      setsAllowed(
        rules[m],
        ids.map((id) => sets.get(id)!)
      )
    )
  })
  /** Values of every team without shared artifacts. */
  function* teams(m = 0, team: Team = []): Generator<number[]> {
    if (m === memberCount) {
      yield valuesOf(team)
      return
    }
    for (const ids of builds[m])
      if (!team.some((other) => other.some((id, slot) => id === ids[slot])))
        yield* teams(m + 1, [...team, ids])
  }
  function valuesOf(team: Team): number[] {
    const inputs: Record<string, number> = {}
    for (const key of keys) inputs[key] = 0
    team.forEach((ids, m) => {
      for (const id of ids) {
        STATS.forEach((name, i) => {
          inputs[key(m, 'art', name)] += stats.get(id)![i]
        })
        const count = key(m, 'artSet', sets.get(id)!)
        if (count in inputs) inputs[count]++
      }
    })
    return nodes.map((node) => evaluate(node, inputs))
  }
  return { problem, teams, valuesOf, next }
}
