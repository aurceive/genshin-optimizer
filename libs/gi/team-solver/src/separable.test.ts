import type { OptNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  dynRead,
  frac,
  min,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { compileIntervalTargets } from './bounds.js'
import { evaluate, random } from './formula.test-util.js'
import {
  createScoreForms,
  createSeparable,
  exponentChoices,
} from './separable.js'

const MEMBERS = 3
const OUTPUTS = 4
/** The last output of each member is one of set counts. */
const FIXED = OUTPUTS - 1
const LO = 0
const HI = 6
const key = (m: number, i: number) => JSON.stringify([m, i])

describe('bounds that fall apart by member', () => {
  const read = (m: number, i: number) => dynRead(key(m, i)) as OptNode
  function randomObjective(next: () => number) {
    const pick = (n: number) => Math.floor(next() * n)
    function build(depth: number): OptNode {
      const child = () => build(depth - 1)
      switch (pick(depth ? 7 : 2)) {
        case 0:
          return constant(1 + pick(5)) as OptNode
        case 1:
          return read(pick(MEMBERS), pick(FIXED))
        case 2:
        case 3:
          return sum(child(), child()) as OptNode
        case 4:
          return prod(child(), child()) as OptNode
        case 5:
          return next() < 0.5
            ? (min(child(), child()) as OptNode)
            : (frac(child(), 1 + pick(9)) as OptNode)
        default:
          return threshold(
            read(pick(MEMBERS), FIXED),
            2,
            child(),
            child()
          ) as OptNode
      }
    }
    return sum(build(3), prod(read(0, 0), read(1, 0))) as OptNode
  }
  const lists = (value: (m: number, i: number) => number) =>
    Array.from({ length: MEMBERS }, (_, m) =>
      Array.from({ length: OUTPUTS }, (_, i) => value(m, i))
    )

  it('bounds the objective, and is equal to it at the reference', () => {
    const next = random(5)
    let checked = 0
    let tight = 0
    for (let round = 0; round < 200; round++) {
      const objective = randomObjective(next)
      const separate = createSeparable(
        objective,
        (path) => JSON.parse(path),
        lists((_, i) => i).map((list) => list.map((i) => i === FIXED)),
        lists(() => LO),
        lists(() => HI)
      )
      const exactly = (outputs: number[][]) =>
        evaluate(
          objective,
          Object.fromEntries(
            outputs.flatMap((list, m) => list.map((x, i) => [key(m, i), x]))
          )
        )
      const counts = lists(() => Math.floor(next() * 5))
      const point = () =>
        lists((m, i) =>
          i === FIXED
            ? counts[m][i]
            : next() < 0.05
              ? 0
              : LO + next() * (HI - LO)
        )
      const reference = point()
      const value = exactly(reference)
      const choices = exponentChoices(MEMBERS)
      const separable = separate(
        reference,
        value,
        choices[round % choices.length]
      )
      if (!separable) continue
      const boundOf = (outputs: number[][]) =>
        separable.members.reduce(
          (x, { score, power }, m) => x * score(outputs[m]) ** power,
          separable.value
        )
      if (reference.flat().every((x) => x > 0)) {
        expect(boundOf(reference) / value).toBeCloseTo(1, 9)
        tight++
      }
      for (let i = 0; i < 50; i++) {
        const outputs = point()
        const exact = exactly(outputs)
        expect(boundOf(outputs)).toBeGreaterThanOrEqual(exact * (1 - 1e-9))
        checked++
      }
      // the gain is about one member next to the reference builds of the others
      separable.members.forEach(({ gain }, m) => {
        const outputs = reference.map((list, i) =>
          i === m ? point()[m] : list
        )
        expect(value * gain(outputs[m])).toBeGreaterThanOrEqual(
          exactly(outputs) * (1 - 1e-9)
        )
      })
    }
    expect(checked).toBeGreaterThan(5000)
    expect(tight).toBeGreaterThan(20)
  })

  it('knows exponents whose reciprocals add up to 1', () => {
    expect(exponentChoices(1)).toEqual([[1]])
    expect(exponentChoices(2)).toEqual([[2, 2]])
    const choices = exponentChoices(4)
    expect(choices[0]).toEqual([4, 4, 4, 4])
    expect(choices).toContainEqual([3, 6, 3, 6])
    for (const list of choices)
      expect(list.reduce((sum, x) => sum + 1 / x, 0)).toBeCloseTo(1, 12)
    expect(new Set(choices.map(String)).size).toBe(choices.length)
  })

  it('has linear bounds of the logarithm of a score', () => {
    const next = random(11)
    const stats = ['x', 'y', 'z']
    const keyIndex = new Map(stats.map((name, i) => [name, i]))
    const stat = (i: number) => dynRead(stats[i]) as OptNode
    const outputs = [
      sum(3, stat(0)),
      prod(sum(1, stat(0)), sum(2, prod(0.5, stat(1)))),
      sum(1, prod(sum(0.5, stat(2)), min(1, sum(0.1, prod(0.2, stat(1)))))),
    ] as OptNode[]
    const values = compileIntervalTargets(outputs, keyIndex)
    const formsOf = createScoreForms(outputs, keyIndex, new Set([0, 1, 2]))
    for (let round = 0; round < 60; round++) {
      const objective = sum(
        ...Array.from({ length: 4 }, () =>
          prod(
            sum(next() < 0.3 ? 0 : 1, prod(1 + next(), read(0, 0))),
            read(0, 1 + Math.floor(next() * 2)),
            read(1, 0)
          )
        )
      ) as OptNode
      const separate = createSeparable(
        objective,
        (path) => JSON.parse(path),
        [[false, false, false], [false]],
        [[0, 0, 0], [0]],
        [[99, 99, 99], [9]]
      )
      const { members } = separate([[4, 5, 2], [3]], 100)!
      for (const power of [1, 2]) {
        const forms = formsOf(members[0], power)
        const worth = power === 1 ? members[0].gain : members[0].score
        const lo = Float64Array.from(stats, () => next() * 4)
        const hi = lo.map((x) => x + next() * 5)
        const at = () => lo.map((x, k) => x + next() * (hi[k] - x))
        const out = forms(lo, hi, at())
        const stride = stats.length + 1
        for (let i = 0; i < 50; i++) {
          const x = at()
          const bound = stats.reduce(
            (sum, _, k) => sum + out[stride + 1 + k] * x[k],
            out[stride]
          )
          expect(bound).toBeGreaterThanOrEqual(
            Math.log(worth(values(x, x), 2)) - 1e-9
          )
        }
      }
    }
  })
})
