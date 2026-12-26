import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import type { TeamConstraint, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { hostedWorker } from './fixture.test-util'
import { loadTeamProblem } from './problemExport'
import {
  exportSearchDatabase,
  searchTeam,
  type TeamSearchProgress,
} from './searchTeam'

/** Searches in this thread, for `ms` at most. */
async function search(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: readonly TeamConstraint[],
  ms: number
) {
  let last: TeamSearchProgress | undefined
  for await (const event of searchTeam(
    exportSearchDatabase(database),
    teamId,
    { objective, constraints },
    {
      threads: 1,
      createWorker: hostedWorker,
      signal: AbortSignal.timeout(ms),
    }
  ))
    last = event
  return last!
}

const problemPath = process.env['GO_TEAM_PROBLEM']

/**
 * The best team of an exported problem:
 * GO_TEAM_PROBLEM=<file> [GO_TEAM_EXPECT=<its objective>].
 */
describe.skipIf(!problemPath)('an exported problem', () => {
  it('has its best team proven', async () => {
    const { problem, database } = loadTeamProblem(
      JSON.parse(readFileSync(problemPath!, 'utf8'))
    )
    const started = performance.now()
    const { status, best } = await search(
      database,
      problem.teamId,
      problem.objective,
      problem.constraints,
      600_000
    )
    const seconds = (performance.now() - started) / 1000
    console.log(JSON.stringify({ status, seconds, best }))
    expect(status).toBe('proven')
    const expected = process.env['GO_TEAM_EXPECT']
    if (expected)
      expect(best!.value.objective / Number(expected)).toBeCloseTo(1, 9)
  }, 3_600_000)
})

const databasePath = process.env['GO_TEAM_SURVEY']

/**
 * Every target of every team in a database, each searched for a minute at most:
 * GO_TEAM_SURVEY=<database export> GO_TEAM_SURVEY_LOG=<file>
 * [GO_TEAM_SURVEY_MS=<time per target>] [GO_TEAM_SURVEY_PART=1/4].
 *
 * Run again with the same log, it goes on after the target started last.
 */
describe.skipIf(!databasePath)('survey of a database', () => {
  it('searches every target', async () => {
    const ms = Number(process.env['GO_TEAM_SURVEY_MS'] ?? 60_000)
    const [part, parts] = (process.env['GO_TEAM_SURVEY_PART'] ?? '1/1')
      .split('/')
      .map(Number)
    const logFile = process.env['GO_TEAM_SURVEY_LOG']!
    const database = new ArtCharDatabase(1, new SandboxStorage({}))
    database.importGOOD(
      JSON.parse(readFileSync(databasePath!, 'utf8')),
      false,
      false,
      true
    )
    const cases = database.teams.entries.flatMap(([teamId, team]) => {
      const targets: TeamTargetSpec[] = [
        ...(team.teamTargets ?? []).map(({ expression }) => ({ expression })),
        ...team.loadoutData.flatMap((loadout) =>
          loadout
            ? (
                database.teamChars.get(loadout.teamCharId)
                  ?.customMultiTargets ?? []
              ).map(({ name }) => ({
                teamCharId: loadout.teamCharId,
                customTarget: name,
              }))
            : []
        ),
      ]
      return targets.map((target) => ({ teamId, target }))
    })
    const seen = new Set(
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).i)
        : []
    )
    const log = (entry: object) =>
      appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
    for (const [i, { teamId, target }] of cases.entries()) {
      if (i % parts !== part - 1 || seen.has(i)) continue
      log({ i, teamId, target })
      const started = performance.now()
      let result: string
      let record: number | undefined
      try {
        const { status, best } = await search(database, teamId, target, [], ms)
        result = status
        record = best?.value.objective
      } catch (error) {
        result = `error: ${error instanceof Error ? error.message : error}`
      }
      const seconds = (performance.now() - started) / 1000
      log({ i, result, record, seconds })
    }
    console.log(`searched ${cases.length} targets`)
  }, 7_200_000)
})
