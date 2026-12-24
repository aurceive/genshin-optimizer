import type { OptNode } from '@genshin-optimizer/gi/wr'
import { dynRead, prod, sum, threshold } from '@genshin-optimizer/gi/wr'
import { evaluate, random } from './formula.test-util.js'
import { createTeamModel } from './model.js'
import { setsAllowed, type TeamProblem } from './problem.js'
import { randomProblem } from './randomProblem.test-util.js'

describe('model of a problem', () => {
  it('knows the direction of every input at every reachable point', () => {
    const next = random(3)
    const seen = new Set<number>()
    for (let seed = 1; seed <= 60; seed++) {
      const { problem } = randomProblem(seed * 7919, 2, 3)
      const model = createTeamModel(problem)
      // the directions hold for the sums that builds can reach
      const extreme = (pick: (...values: number[]) => number) =>
        problem.inputs.map(({ member }, k) =>
          problem.members[member].slots.reduce(
            (total, artifacts) =>
              total +
              pick(
                ...artifacts.map(
                  ({ values }) => values.find(([i]) => i === k)?.[1] ?? 0
                )
              ),
            0
          )
        )
      const bottom = extreme(Math.min)
      const top = extreme(Math.max)
      for (let point = 0; point < 20; point++) {
        const low = bottom.map((x, k) =>
          Math.floor(x + next() * (top[k] - x + 1))
        )
        problem.inputs.forEach((_, k) => {
          const direction = model.directions[k]
          seen.add(direction)
          if (direction === 2) return
          const high = [...low]
          high[k] = low[k] + next() * (top[k] - low[k])
          const at = (values: number[]) =>
            model.evaluate(Float64Array.from(values))
          const before = at(low)
          const after = at(high)
          problem.targets.forEach((_, t) => {
            const change = after[t] - before[t]
            const slack = 1e-9 * Math.max(1, Math.abs(before[t]))
            if (direction === 0) expect(Math.abs(change)).toBeLessThan(slack)
            else expect(change * direction).toBeGreaterThan(-slack)
          })
        })
      }
    }
    expect([...seen].sort()).toEqual([-1, 0, 1, 2])
  })

  it('computes the targets', () => {
    const next = random(5)
    for (let seed = 1; seed <= 60; seed++) {
      const { problem } = randomProblem(seed * 7919, 2, 3)
      const model = createTeamModel(problem)
      // of a team, since other values are never asked for
      const values = problem.inputs.map(() => 0)
      for (const { slots } of problem.members)
        for (const artifacts of slots)
          for (const [input, value] of artifacts[
            Math.floor(next() * artifacts.length)
          ].values)
            values[input] += value
      const named = Object.fromEntries(
        problem.inputs.map(({ key }, i) => [key, values[i]])
      )
      const outputs = model.evaluate(Float64Array.from(values))
      problem.targets.forEach((target, i) => {
        expect(outputs[i]).toBeCloseTo(evaluate(target, named), 9)
      })
    }
  })

  it('sees whether set counts are only compared with 2 and 4', () => {
    const problem = (target: OptNode): TeamProblem => ({
      targets: [target],
      minima: [],
      inputs: [
        { key: 'atk', member: 0 },
        { key: 'A', member: 0, set: 'A' },
      ],
      members: [
        {
          slots: [0, 1, 2, 3, 4].map((slot) => [
            {
              id: `a${slot}`,
              set: 'A',
              values: [
                [0, 5],
                [1, 1],
              ],
            },
            { id: `b${slot}`, set: 'B', values: [] },
          ]),
        },
      ],
    })
    const atk = dynRead('atk')
    const count = dynRead('A')
    const supported = (target: unknown) =>
      createTeamModel(problem(target as OptNode)).thresholdCounts
    expect(supported(prod(atk, threshold(count, 4, 2, 1)))).toBe(true)
    expect(supported(prod(atk, threshold(count, 3, 2, 1)))).toBe(false)
    expect(supported(sum(atk, count))).toBe(false)
    expect(supported(threshold(atk, 2, count, 1))).toBe(false)
    expect(supported(count)).toBe(false)
  })
})

it('allows sets by their pieces and single pieces', () => {
  const rules = { sets: { A: [0, 1], B: [4, 5] }, rainbow: [0, 1, 2] }
  expect(setsAllowed(rules, ['B', 'B', 'B', 'B', 'A'])).toBe(true)
  expect(setsAllowed(rules, ['B', 'B', 'B', 'A', 'A'])).toBe(false)
  // a set that must be there
  expect(setsAllowed(rules, ['C', 'C', 'C', 'C', 'A'])).toBe(false)
  expect(
    setsAllowed({ sets: {}, rainbow: [0, 1, 2] }, ['A', 'B', 'C', 'D', 'D'])
  ).toBe(false)
  expect(setsAllowed(undefined, ['A', 'B', 'C', 'D', 'E'])).toBe(true)
})
