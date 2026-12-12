import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { TeamTargetSpec } from './teamCandidate'
import {
  type PreparedTeamSearch,
  prepareTeamStarts,
  runLocalStart,
} from './teamConstructiveSearch'
import type { LocalScore } from './teamLocalSearch'
import {
  type RegionSearchEvent,
  type RegionSearchState,
  searchTeamRegions,
} from './teamRegionSearch'
import type { SearchAssignment } from './teamSearchTypes'

/** Everything a search thread needs; the same in every thread of a run. */
export type TeamSearchProblem = {
  database: ReturnType<ArtCharDatabase['exportGOOD']>
  teamId: string
  objective: TeamTargetSpec
  constraints: { target: TeamTargetSpec; minimum: number }[]
}

export type TeamSearchCommand =
  /** `regions`: this thread will search regions, not only run starts. */
  | { command: 'prepare'; problem: TeamSearchProblem; regions: boolean }
  /** Run one start of the local search for at most `ms`. */
  | { command: 'start'; seed: number; ms: number }
  | {
      command: 'regions'
      seeds: SearchAssignment[]
      resume?: RegionSearchState
      maxRegions: number
      progressEvery: number
    }
  /** Ends the region search, also one that has not begun. */
  | { command: 'cancel' }

export type TeamSearchReply =
  /** The thread's code is loaded; sent once, before anything else. */
  | { reply: 'loaded' }
  /** `starts`: whether the problem has a local search at all. */
  | { reply: 'prepared'; starts: boolean }
  | {
      reply: 'record'
      seed: number
      team: SearchAssignment
      value: LocalScore
    }
  /** `complete` is false when the time ran out inside the start. */
  | { reply: 'startDone'; seed: number; value?: LocalScore; complete: boolean }
  | { reply: 'event'; event: RegionSearchEvent }
  | { reply: 'error'; message: string }

/** The search side of a worker, separate from `self` so tests can host it. */
export function createTeamSearchHost(
  post: (reply: TeamSearchReply) => void,
  prepare: (problem: TeamSearchProblem) => {
    local?: PreparedTeamSearch['local']
    complete: () => Promise<Pick<PreparedTeamSearch, 'options'>>
  } = prepareProblem
) {
  const controller = new AbortController()
  let local: PreparedTeamSearch['local']
  let regions: ReturnType<ReturnType<typeof prepare>['complete']> | undefined

  async function handle(data: TeamSearchCommand) {
    switch (data.command) {
      case 'cancel':
        controller.abort()
        return
      case 'prepare': {
        const prepared = prepare(data.problem)
        local = prepared.local
        if (data.regions) {
          regions = prepared.complete()
          await regions
        }
        post({ reply: 'prepared', starts: !!local })
        return
      }
      case 'start': {
        if (!local) throw new Error('The search was not prepared for starts')
        const deadline = performance.now() + data.ms
        const { seed } = data
        const shouldStop = () => performance.now() > deadline
        const value = await runLocalStart(local, seed, {
          shouldStop,
          onRecord: (team, value) =>
            post({ reply: 'record', seed, team, value }),
        })
        post({ reply: 'startDone', seed, value, complete: !shouldStop() })
        return
      }
      case 'regions': {
        const search = await regions
        if (!search) throw new Error('The search was not prepared')
        const { seeds, resume, maxRegions, progressEvery } = data
        for await (const event of searchTeamRegions({
          ...search.options,
          seeds,
          resume,
          maxRegions,
          progressEvery,
          signal: controller.signal,
        }))
          post({ reply: 'event', event })
      }
    }
  }
  post({ reply: 'loaded' })
  return async (data: TeamSearchCommand) => {
    try {
      await handle(data)
    } catch (error) {
      post({
        reply: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function prepareProblem(problem: TeamSearchProblem) {
  const database = new ArtCharDatabase(1, new SandboxStorage({}))
  // invalid entries are reported by the preparation, which imports it again
  database.importGOOD(problem.database, false, false, true)
  return prepareTeamStarts(
    database,
    problem.teamId,
    problem.objective,
    problem.constraints
  )
}
