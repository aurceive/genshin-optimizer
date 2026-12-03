import { readFileSync } from 'node:fs'
import { evaluateTeamBaseline } from './teamBaseline'

const exportPath = process.env['GO_TEAM_BASELINE_EXPORT']

it('rejects non-Genshin Optimizer exports', () => {
  expect(() =>
    evaluateTeamBaseline(Buffer.from('{"format":"GOOD","source":"other"}'))
  ).toThrow('Expected a Genshin Optimizer GOOD export')
})

describe.skipIf(!exportPath)('team_77 baseline', () => {
  it('recalculates the selected builds and reports the constraint', () => {
    if (!exportPath) throw new Error('GO_TEAM_BASELINE_EXPORT is required')
    const result = evaluateTeamBaseline(readFileSync(exportPath))
    console.log(JSON.stringify(result, null, 2))
    expect(result.inputSha256).toBe(
      '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
    )
    expect(result.objective.value).toBeCloseTo(8267474.407699972, 4)
    expect(result.constraint.value).toBeCloseTo(0.939717601039, 10)
    expect(result.constraint.minimum).toBe(0.9397)
    expect(result.checks.favProb).toBe(true)
    expect(result.checks.artifactFilters).toBe(true)
    expect(result.domains[0].bySlot).toEqual({
      flower: 118,
      plume: 128,
      sands: 18,
      goblet: 14,
      circlet: 86,
    })
    expect(result.combinationsBeforeSetAndUniqueness).toBe(
      '405842790079296559148939351775592316928000'
    )
  })
})
