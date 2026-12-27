import type { OptNode } from '@genshin-optimizer/gi/wr'
import { dynRead, prod, softGoal, sum } from '@genshin-optimizer/gi/wr'
import { evaluate } from './formula.test-util.js'
import { outputKey, splitMemberOutputs } from './memberOutputs.js'
import { createAnalysis } from './monotonicity.js'

describe('outputs of members', () => {
  const read = (key: string) => dynRead(key) as OptNode
  /** Stats of member 0 and 1, each between 0 and 3. */
  const split = (target: OptNode) => {
    const analyze = createAnalysis(() => [0, 3])
    return splitMemberOutputs(
      [target],
      (key) => +key[1],
      2,
      (node) => analyze(node).interval[0] < 0
    )
  }

  it('leaves constants to the joint target', () => {
    const { outputs } = split(
      prod(
        sum(1, prod(2, read('a0'))),
        sum(3, prod(5, read('a0'))),
        read('a1')
      ) as OptNode
    )
    // both sums are of the same member, so they are one output
    expect(outputs.map(({ length }) => length)).toEqual([1, 1])
    const { outputs: apart } = split(
      sum(
        prod(sum(1, prod(2, read('a0'))), read('a1')),
        prod(sum(3, prod(5, read('a0'))), read('b1'))
      ) as OptNode
    )
    expect(apart[0]).toEqual([read('a0')])
  })

  it('keeps a factor whole that a soft goal is a part of', () => {
    const goal = softGoal(sum(1, read('a0')) as OptNode, 2.2, 1, 10)
    const factor = sum(0.7, prod(0.3, goal)) as OptNode
    const target = prod(sum(read('b0'), read('a1')), factor) as OptNode
    const { outputs, joint } = split(target)
    expect(outputs[0]).toContain(factor)
    for (const a0 of [0, 0.4, 1.2, 3]) {
      const stats = { a0, b0: 2, a1: 1 }
      const values = Object.fromEntries(
        outputs.flatMap((list, m) =>
          list.map((node, i) => [outputKey(m, i), evaluate(node, stats)])
        )
      )
      expect(Math.min(...Object.values(values))).toBeGreaterThanOrEqual(0)
      expect(evaluate(joint[0], values)).toBeCloseTo(evaluate(target, stats), 9)
    }
  })
})
