import { appendFileSync, readFileSync } from 'node:fs'
import {
  localSeeds,
  prepareConstructiveTeamSearch,
} from './teamConstructiveSearch'
import { loadTeamProblem } from './teamProblemExport'

const problemPath = process.env['GO_TEAM_PROBLEM']

/**
 * Local search for a starting record on an exported problem:
 * GO_TEAM_PROBLEM=<file> [GO_TEAM_LOCAL_MS=<ms>] [GO_TEAM_EXPECT=<objective>].
 */
describe.skipIf(!problemPath)('local search on an exported problem', () => {
  it('finds a verified starting record', async () => {
    const { problem, database } = loadTeamProblem(
      JSON.parse(readFileSync(problemPath!, 'utf8'))
    )
    const prepared = await prepareConstructiveTeamSearch(
      database,
      problem.teamId,
      problem.objective,
      problem.constraints
    )
    const started = performance.now()
    if (process.env['GO_TEAM_LOCAL_LOG'])
      appendFileSync(process.env['GO_TEAM_LOCAL_LOG'], 'prepared\n')
    const seeds = await localSeeds(prepared, {
      ms: Number(process.env['GO_TEAM_LOCAL_MS'] ?? 600_000),
      log: process.env['GO_TEAM_LOCAL_LOG']
        ? (message) =>
            appendFileSync(
              process.env['GO_TEAM_LOCAL_LOG']!,
              `${((performance.now() - started) / 1000).toFixed(1)}s ${message}\n`
            )
        : undefined,
    })
    const seconds = (performance.now() - started) / 1000
    expect(seeds.length).toBe(1)
    const evaluation = prepared.evaluator.evaluate(seeds[0])
    console.log(
      JSON.stringify({
        current: problem.current.evaluation?.objective,
        local: evaluation.objective,
        feasible: evaluation.feasible,
        seconds,
        seed: seeds[0],
      })
    )
    expect(evaluation.feasible).toBe(true)
    const expected = process.env['GO_TEAM_EXPECT']
    if (expected)
      expect(evaluation.objective).toBeGreaterThanOrEqual(
        Number(expected) * (1 - 1e-12)
      )
  }, 3_600_000)
})
