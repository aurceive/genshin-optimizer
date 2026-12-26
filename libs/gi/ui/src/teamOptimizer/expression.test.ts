import type { NumNode } from '@genshin-optimizer/gi/wr'
import { constant, optimize } from '@genshin-optimizer/gi/wr'
import {
  evaluateTeamExpression,
  parseTeamExpression,
  type TeamExpression,
  teamExpressionNode,
  teamExpressionRefs,
} from './expression'

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

describe('team expressions', () => {
  it('parses member targets, operators, precedence and functions', () => {
    const e = parseTeamExpression(
      '([Mitya: DMG*ERM] + [Odette: DMG]) * threshold([Valeriy: Fav prob], 0.9397, 1, 0) - -2 / 4'
    )
    expect(teamExpressionRefs(e)).toEqual([
      { character: 'Mitya', target: 'DMG*ERM' },
      { character: 'Odette', target: 'DMG' },
      { character: 'Valeriy', target: 'Fav prob' },
    ])
    const values: Record<string, number> = {
      'Mitya|DMG*ERM': 100,
      'Odette|DMG': 20,
      'Valeriy|Fav prob': 0.95,
    }
    const leaf = (c: string, t: string) => values[`${c}|${t}`]
    expect(evaluateTeamExpression(e, leaf)).toBe(120 + 0.5)
    values['Valeriy|Fav prob'] = 0.9
    expect(evaluateTeamExpression(e, leaf)).toBe(0.5)
    expect(
      evaluateTeamExpression(
        parseTeamExpression(
          'clamp(0, 1, 3) + avg(1, 2, 6) + sum_fraction(1, 3)'
        ),
        leaf
      )
    ).toBe(1 + 3 + 0.25)
  })

  it('has a smooth factor for a stat with a goal', () => {
    const at = (x: number, rest = '') => {
      const e = parseTeamExpression(`soft_goal(${x}, 1.8${rest})`)
      const value = evaluateTeamExpression(e, () => Number.NaN)
      const [node] = optimize([teamExpressionNode(e, () => constant(0))], {})
      expect((node as { value: number }).value).toBeCloseTo(value, 12)
      return value
    }
    expect(at(1.8)).toBe(1)
    // the same price of 1% on both sides of the goal, so there is no break
    expect(at(1.8 * 0.99)).toBeCloseTo(0.99, 3)
    expect(at(1.8 * 1.01)).toBeCloseTo(1.01, 3)
    // 1 - 0.2 / 0.8 and 1 + 0.2 / 1.8
    expect(at(1.8 * 0.8)).toBeCloseTo(0.75, 12)
    expect(at(1.8 * 1.2)).toBeCloseTo(1 + 0.2 / 1.8, 12)
    expect(at(0.5)).toBe(0)
    expect(at(1e6)).toBeCloseTo(1.25, 4)
    // 0 makes a side straight, more bends it more
    expect(at(1.8 * 0.8, ', 0, 0')).toBeCloseTo(0.8, 12)
    expect(at(1.8 * 1.2, ', 0, 0')).toBeCloseTo(1.2, 12)
    expect(at(1.8 * 0.8, ', 2')).toBeLessThan(0.75)
    expect(at(1.8 * 1.2, ', 1, 8')).toBeLessThan(at(1.8 * 1.2))
  })

  it('takes an empty expression for 0', () => {
    for (const text of ['', ' \n'])
      expect(parseTeamExpression(text)).toEqual({ type: 'const', value: 0 })
  })

  it('reports syntax errors with positions', () => {
    for (const [text, message] of [
      ['1 +', 'Unexpected end'],
      ['[Mitya DMG]', 'Expected [Character: target name]'],
      ['[Mitya: DMG', 'Unclosed'],
      ['foo(1)', 'Unknown function'],
      ['clamp(1, 2)', 'Wrong number of arguments'],
      ['(1 + 2', 'Expected ")"'],
      ['1 2', 'Unexpected "2"'],
    ] as const)
      expect(() => parseTeamExpression(text)).toThrow(message)
  })

  it('builds WR formulas with the same value as direct evaluation', () => {
    const next = random(5)
    const leaves = ['a', 'b', 'c']
    function build(depth: number): TeamExpression {
      const pick = Math.floor(next() * (depth ? 9 : 2))
      const child = () => build(depth - 1)
      switch (pick) {
        case 0:
          return { type: 'const', value: Math.round(next() * 400 - 200) / 100 }
        case 1:
          return {
            type: 'ref',
            character: leaves[Math.floor(next() * 3)],
            target: 'x',
          }
        case 2:
          return {
            type: 'op',
            op: (['+', '-', '*', '/'] as const)[Math.floor(next() * 4)],
            args: [child(), child()],
          }
        case 3:
          return { type: 'neg', arg: child() }
        case 4:
          return { type: 'call', name: 'min', args: [child(), child()] }
        case 5:
          return {
            type: 'call',
            name: 'max',
            args: [child(), child(), child()],
          }
        case 6:
          return {
            type: 'call',
            name: 'clamp',
            args: [child(), child(), child()],
          }
        case 7:
          return {
            type: 'call',
            name: 'threshold',
            args: [child(), child(), child(), child()],
          }
        default:
          return { type: 'call', name: 'avg', args: [child(), child()] }
      }
    }
    let checked = 0
    for (let n = 0; n < 300; n++) {
      const e = build(4)
      const values = Object.fromEntries(
        leaves.map((k) => [k, Math.round(next() * 600 - 300) / 100])
      )
      const direct = evaluateTeamExpression(e, (c) => values[c])
      const [folded] = optimize(
        [teamExpressionNode(e, (c) => constant(values[c]) as NumNode)],
        {},
        () => false
      )
      if (!Number.isFinite(direct)) continue
      expect(folded.operation).toBe('const')
      const value = (folded as { value: number }).value
      expect(Math.abs(value - direct)).toBeLessThanOrEqual(
        1e-9 * Math.max(1, Math.abs(direct))
      )
      checked++
    }
    expect(checked).toBeGreaterThan(200)
  })
})
