import type {
  ArtCharDatabase,
  TeamRegionCheckpoint,
} from '@genshin-optimizer/gi/db'
import type { TeamTargetSpec } from './teamCandidate'
import { runConstructiveTeamSearch } from './teamConstructiveSearch'
import type {
  RegionSearchEvent,
  RegionSearchMetrics,
  RegionSearchOptions,
} from './teamRegionSearch'

export async function* runPersistedConstructiveTeamSearch(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[],
  options: {
    maxRegions: number
    progressEvery: number
    signal?: AbortSignal
    resumeId?: string
    metrics?: RegionSearchMetrics
    onVerified?: RegionSearchOptions['onVerified']
    /** Runs the search, e.g. in workers; by default on this thread. */
    search?: (
      ...args: Parameters<typeof runConstructiveTeamSearch>
    ) => AsyncIterable<RegionSearchEvent>
  }
): AsyncGenerator<RegionSearchEvent & { runId: string }> {
  const saved = options.resumeId
    ? database.teamOptimizerCheckpoints.get(options.resumeId)
    : undefined
  if (options.resumeId && saved?.version !== 6)
    throw new Error('Constructive search checkpoint not found')
  if (
    saved &&
    (saved.version !== 6 ||
      saved.teamId !== teamId ||
      JSON.stringify(saved.config) !==
        JSON.stringify({ objective, constraints }))
  )
    throw new Error('Saved search does not match the requested settings')
  const previous = saved?.version === 6 ? saved : undefined
  const algorithm = 'constructive-regions-v5' as const
  const started = performance.now()
  let runId = options.resumeId
  let last: RegionSearchEvent['state'] | undefined = previous?.state
  let terminal = false

  function save(
    state: RegionSearchEvent['state'],
    status: TeamRegionCheckpoint['status'],
    failureMessage?: string
  ): string {
    const common = {
      version: 6 as const,
      teamId,
      algorithm,
      config: { objective, constraints },
      state,
      elapsedMs: (previous?.elapsedMs ?? 0) + performance.now() - started,
      timestamp: Date.now(),
    }
    let checkpoint: TeamRegionCheckpoint
    if (status === 'failed') {
      if (!failureMessage) throw new Error('Failure message is required')
      checkpoint = { ...common, status, failureMessage }
    } else checkpoint = { ...common, status, failureMessage: undefined }
    const checkpoints = database.teamOptimizerCheckpoints
    checkpoints.prune(runId, JSON.stringify(checkpoint).length)
    try {
      if (!runId) {
        runId = checkpoints.new(checkpoint)
        if (!runId)
          throw new Error('Failed to create constructive search checkpoint')
      } else if (!checkpoints.set(runId, checkpoint)) {
        throw new Error('Failed to update constructive search checkpoint')
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError')
        throw new Error(
          'Browser storage is full: the search could not be saved. Delete saved searches or free space in the database.'
        )
      throw error
    }
    return runId
  }

  try {
    const { search = runConstructiveTeamSearch, ...searchOptions } = options
    for await (const event of search(database, teamId, objective, constraints, {
      ...searchOptions,
      resume: previous?.state,
    })) {
      last = event.state
      if (event.kind === 'finished' && !event.reason)
        throw new Error('Finished search did not report a reason')
      const id = save(
        event.state,
        event.kind === 'finished' && event.reason ? event.reason : 'running'
      )
      if (event.kind === 'finished') terminal = true
      yield { ...event, runId: id }
    }
  } catch (error) {
    terminal = true
    if (runId && last) {
      try {
        const message = error instanceof Error ? error.message : String(error)
        save(last, 'failed', message || 'Unknown search error')
      } catch (saveError) {
        throw new AggregateError(
          [error, saveError],
          'Constructive search failed and could not save its failure state'
        )
      }
    }
    throw error
  } finally {
    if (!terminal && runId && last) save(last, 'cancelled')
  }
}
