import { readFileSync, writeFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamCandidateEvaluator } from './teamCandidate'
import { prepareConstructiveTeamSearch } from './teamConstructiveSearch'
import {
  exportTeamProblem,
  loadTeamProblem,
  teamProblemFileName,
} from './teamProblemExport'
import { type RegionSearchEvent, searchTeamRegions } from './teamRegionSearch'

const baseline = process.env['GO_TEAM_BASELINE_EXPORT']
const problemPath = process.env['GO_TEAM_PROBLEM']

describe.skipIf(!baseline)('team problem export', () => {
  it('round-trips a problem with an expression objective', () => {
    const db = new ArtCharDatabase(1, new SandboxStorage({}))
    db.importGOOD(
      JSON.parse(readFileSync(baseline!, 'utf8')),
      false,
      false,
      true
    )
    const team = db.teams.get('team_77')!
    const valeriy = team.loadoutData.find(
      (entry) => entry && db.teamChars.get(entry.teamCharId)?.key === 'Valeriy'
    )!.teamCharId
    const problem = exportTeamProblem(
      db,
      'team_77',
      { expression: '[Mitya: DMG*ERM] + [Valeriy: ATK*ERM]' },
      [
        {
          target: { teamCharId: valeriy, customTarget: 'Fav prob' },
          minimum: 0.9397,
        },
      ]
    )
    if (process.env['GO_TEAM_PROBLEM_OUT'])
      writeFileSync(process.env['GO_TEAM_PROBLEM_OUT'], JSON.stringify(problem))
    expect(problem.current.violations).toEqual([])
    expect(problem.database.teamOptimizerCheckpoints).toBeUndefined()
    expect(teamProblemFileName(problem)).toMatch(/^team-problem_.+\.json$/)
    const { problem: loaded, database } = loadTeamProblem(
      JSON.parse(JSON.stringify(problem))
    )
    const evaluator = createTeamCandidateEvaluator(
      database,
      loaded.teamId,
      loaded.objective,
      loaded.constraints
    )
    expect(evaluator.initial).toEqual(problem.current.assignment)
    expect(evaluator.evaluate(evaluator.initial)).toEqual(
      problem.current.evaluation
    )
  }, 600000)
})

/**
 * Runs the covering search on an exported problem:
 * GO_TEAM_PROBLEM=<file> [GO_TEAM_REGION_BUDGET=<regions>].
 */
describe.skipIf(!problemPath)('exported team problem', () => {
  it('searches the problem and reports the best team', async () => {
    const { problem, database } = loadTeamProblem(
      JSON.parse(readFileSync(problemPath!, 'utf8'))
    )
    const evaluator = createTeamCandidateEvaluator(
      database,
      problem.teamId,
      problem.objective,
      problem.constraints
    )
    const current = evaluator.check(evaluator.initial).length
      ? undefined
      : evaluator.evaluate(evaluator.initial)
    // the snapshot reproduces the value recorded at export
    expect(current).toEqual(problem.current.evaluation)
    console.log(
      'problem:',
      JSON.stringify({
        team: problem.teamName,
        objective: problem.objective,
        constraints: problem.constraints,
        current,
      })
    )
    const prepared = await prepareConstructiveTeamSearch(
      database,
      problem.teamId,
      problem.objective,
      problem.constraints
    )
    const started = performance.now()
    let last: RegionSearchEvent | undefined
    for await (const event of searchTeamRegions({
      ...prepared.options,
      maxRegions: Number(process.env['GO_TEAM_REGION_BUDGET'] ?? 2000),
      progressEvery: 1000,
      onVerified: () => undefined,
    }))
      last = event
    const best = last?.state.best
    if (best)
      expect(evaluator.evaluate(best.assignment)).toEqual(best.evaluation)
    console.log(
      'search result:',
      JSON.stringify({
        reason: last?.reason,
        regions: last?.state.counts.regions,
        verified: last?.state.counts.verified,
        best: best?.evaluation,
        bestVsCurrent:
          best && current
            ? best.evaluation.objective / current.objective - 1
            : undefined,
        seconds: (performance.now() - started) / 1000,
        frontier: last?.state.frontier.length,
        stateChars: last ? JSON.stringify(last.state).length : undefined,
      })
    )
  }, 3600000)
})
