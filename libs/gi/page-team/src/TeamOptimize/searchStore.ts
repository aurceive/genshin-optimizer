import type { ArtCharDatabase, TeamOptResult } from '@genshin-optimizer/gi/db'
import type {
  TeamAssignment,
  TeamSearchProgress,
} from '@genshin-optimizer/gi/ui'
import type { TeamSearchConfig } from './targets'

export type TeamSearchRequest = {
  database: ArtCharDatabase
  teamId: string
  config: TeamSearchConfig
  /** The saved result to improve or prove, with the time it has already taken. */
  resume?: { resultId: string; elapsedMs: number }
  /** Builds to beat. */
  start?: TeamAssignment
  threads: number
}

export type TeamSearchRunner = (
  request: TeamSearchRequest & { signal: AbortSignal }
) => AsyncIterable<TeamSearchProgress>

/** The running search, or the last finished one. */
export type TeamSearchRun = Readonly<{
  database: ArtCharDatabase
  teamId: string
  config: TeamSearchConfig
  running: boolean
  stopping: boolean
  progress?: TeamSearchProgress
  /** Time of earlier runs of this search, and when this run began and ended. */
  time: { before: number; start: number; end?: number }
  error?: Error
}>

/**
 * Keeps the search outside the page, so that it goes on while the user looks at
 * a character of the team or elsewhere. One search runs at a time.
 */
export function createTeamSearchStore(runner: TeamSearchRunner) {
  let run: TeamSearchRun | undefined
  let controller: AbortController | undefined
  const listeners = new Set<() => void>()
  const publish = (next: TeamSearchRun | undefined) => {
    run = next
    for (const listener of listeners) listener()
  }
  const update = (change: Partial<TeamSearchRun>) =>
    publish({ ...run!, ...change })

  let resultId: string | undefined
  function save({ database, teamId, config }: TeamSearchRequest) {
    const { progress, time } = run!
    // nothing to show later
    if (!progress || (!progress.best && progress.status !== 'proven')) return
    if (!database.teams.get(teamId)) return
    const result: TeamOptResult = {
      teamId,
      config,
      status: progress.status === 'running' ? 'stopped' : progress.status,
      // undefined takes away what an earlier save had
      best: progress.best,
      limit: progress.limit,
      elapsedMs: time.before + Date.now() - time.start,
      timestamp: Date.now(),
    }
    if (!resultId || !database.teamOptResults.set(resultId, result))
      resultId = database.teamOptResults.new(result)
  }

  async function drive(request: TeamSearchRequest, own: AbortController) {
    const unfollow = request.database.teams.follow(
      request.teamId,
      (_key, reason) => {
        if (reason === 'remove') own.abort()
      }
    )
    try {
      for await (const progress of runner({ ...request, signal: own.signal })) {
        const improved = progress.best !== run!.progress?.best
        update({ progress })
        // a page that is closed during the search keeps the best team so far
        if (progress.status !== 'running' || improved) save(request)
      }
    } catch (error) {
      update({
        error: error instanceof Error ? error : new Error(String(error)),
      })
    } finally {
      unfollow()
      update({
        running: false,
        stopping: false,
        time: { ...run!.time, end: Date.now() },
      })
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    get: () => run,
    /** False if another search is running. */
    start(request: TeamSearchRequest): boolean {
      if (run?.running) return false
      controller = new AbortController()
      const { database, teamId, config, resume } = request
      resultId = resume?.resultId
      publish({
        database,
        teamId,
        config,
        running: true,
        stopping: false,
        time: { before: resume?.elapsedMs ?? 0, start: Date.now() },
      })
      void drive(request, controller)
      return true
    },
    stop() {
      if (!run?.running) return
      update({ stopping: true })
      controller?.abort()
    },
    /** Forgets a finished run, so that a saved result can be shown. */
    dismiss() {
      if (run && !run.running) publish(undefined)
    },
  }
}
