import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  RegionSearchEvent,
  TeamSearchStarts,
} from '@genshin-optimizer/gi/ui'
import type { TeamSearchConfig } from './targets'

export type TeamSearchRequest = {
  database: ArtCharDatabase
  teamId: string
  config: TeamSearchConfig
  /** The saved search to continue, with the time it has already taken. */
  resume?: { runId: string; elapsedMs: number }
  threads: number
}

export type TeamSearchRunner = (
  request: TeamSearchRequest & {
    signal: AbortSignal
    onStarts: (starts: TeamSearchStarts) => void
  }
) => AsyncIterable<RegionSearchEvent & { runId: string }>

/** The running search, or the last finished one. */
export type TeamSearchRun = Readonly<{
  database: ArtCharDatabase
  teamId: string
  config: TeamSearchConfig
  running: boolean
  stopping: boolean
  event?: RegionSearchEvent & { runId: string }
  starts?: TeamSearchStarts
  /** Time of earlier runs of this search, and when this run began and ended. */
  time: { before: number; start: number; end?: number }
  error?: string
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

  async function drive(request: TeamSearchRequest, own: AbortController) {
    const unfollow = request.database.teams.follow(
      request.teamId,
      (_key, reason) => {
        if (reason === 'remove') own.abort()
      }
    )
    try {
      for await (const event of runner({
        ...request,
        signal: own.signal,
        onStarts: (starts) => update({ starts }),
      }))
        update({ event })
    } catch (error) {
      update({ error: error instanceof Error ? error.message : String(error) })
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
    /** Forgets a finished run, so that a saved search can be shown. */
    dismiss() {
      if (run && !run.running) publish(undefined)
    },
  }
}
