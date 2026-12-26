import type { ArtCharDatabase, TeamOptResult } from '@genshin-optimizer/gi/db'
import type { TeamSearchProgress } from '@genshin-optimizer/gi/ui'
import type { TeamSearchConfig } from './targets'

export type TeamSearchRequest = {
  database: ArtCharDatabase
  teamId: string
  config: TeamSearchConfig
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
  /** Whether the database may differ from the one that is searched. */
  changed: boolean
  progress?: TeamSearchProgress
  time: { start: number; end?: number }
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
      curve: progress.curve,
      elapsedMs: Date.now() - time.start,
      timestamp: Date.now(),
    }
    if (!resultId || !database.teamOptResults.set(resultId, result))
      resultId = database.teamOptResults.new(result)
  }

  async function drive(request: TeamSearchRequest, own: AbortController) {
    const { database, teamId } = request
    const unfollow = database.teams.follow(teamId, (_key, reason) => {
      if (reason === 'remove') own.abort()
    })
    try {
      for await (const progress of runner({ ...request, signal: own.signal })) {
        const { best, curve } = run!.progress ?? {}
        const improved = progress.best !== best || progress.curve !== curve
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

  let unwatch = () => {}
  /** Notes the first change of anything that the values of teams depend on. */
  function watch({ database }: TeamSearchRequest) {
    unwatch()
    const change = () => {
      unwatch()
      update({ changed: true })
    }
    const { gender } = database
    const unfollows = [
      // the rest of it changes whenever anything is saved
      database.dbMeta.follow(() => {
        if (database.gender !== gender) change()
      }),
      database.teams.followAny(change),
      database.teamChars.followAny(change),
      database.optConfigs.followAny(change),
      database.chars.followAny(change),
      database.weapons.followAny(change),
      database.arts.followAny(change),
      database.builds.followAny(change),
      database.buildTcs.followAny(change),
    ]
    unwatch = () => {
      for (const unfollow of unfollows) unfollow()
      unwatch = () => {}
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
      const { database, teamId, config } = request
      resultId = undefined
      publish({
        database,
        teamId,
        config,
        running: true,
        stopping: false,
        changed: false,
        time: { start: Date.now() },
      })
      watch(request)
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
      if (!run || run.running) return
      unwatch()
      publish(undefined)
    },
  }
}
