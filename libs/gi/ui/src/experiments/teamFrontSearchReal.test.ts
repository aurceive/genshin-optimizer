import { appendFileSync, readFileSync } from 'node:fs'
import { prepareTeamStarts } from './teamConstructiveSearch'
import { loadTeamProblem } from './teamProblemExport'

const problemPath = process.env['GO_TEAM_PROBLEM']

/**
 * Proof of the best team of an exported problem, without a starting record:
 * GO_TEAM_PROBLEM=<file> [GO_TEAM_RECORD=<objective to beat>]
 * [GO_TEAM_EXPECT=<objective>] [GO_TEAM_FRONT_LOG=<file>].
 */
describe.skipIf(!problemPath)('front search on an exported problem', () => {
  it('proves the best team', () => {
    const { problem, database } = loadTeamProblem(
      JSON.parse(readFileSync(problemPath!, 'utf8'))
    )
    const { evaluator, local, fronts } = prepareTeamStarts(
      database,
      problem.teamId,
      problem.objective,
      problem.constraints
    )
    const search = fronts?.()
    if (!search || !local) throw new Error('The targets are not supported')
    const started = performance.now()
    const given = process.env['GO_TEAM_RECORD']
    let record = given ? Number(given) : undefined
    let best: string[][] | undefined
    const logFile = process.env['GO_TEAM_FRONT_LOG']
    for (const _ of search({
      record: () => record,
      onTeam: (team) => {
        const { objective, feasible } = evaluator.evaluate(
          local.toAssignment(team)
        )
        if (!feasible || objective <= record!) return
        record = objective
        best = team
      },
      log: logFile
        ? (message) => appendFileSync(logFile, `${message}\n`)
        : undefined,
    }));
    const seconds = (performance.now() - started) / 1000
    console.log(JSON.stringify({ proven: record, seconds, team: best }))
    const expected = process.env['GO_TEAM_EXPECT']
    if (expected) expect(record).toBeCloseTo(Number(expected), 3)
  }, 3_600_000)
})
