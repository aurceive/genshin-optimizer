import type {
  ArtCharDatabase,
  TeamRegionCheckpoint,
} from '@genshin-optimizer/gi/db'
import { runConstructiveTeamSearch } from './teamConstructiveSearch'
import type { TeamGraphTarget } from './teamDependencyGraph'
import type {
  RegionSearchEvent,
  RegionSearchMetrics,
  RegionSearchOptions,
} from './teamRegionSearch'

export async function* runPersistedConstructiveTeamSearch(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: {
    maxRegions: number
    progressEvery: number
    signal?: AbortSignal
    resumeId?: string
    metrics?: RegionSearchMetrics
    onVerified?: RegionSearchOptions['onVerified']
    algorithm?: TeamRegionCheckpoint['algorithm']
  }
): AsyncGenerator<RegionSearchEvent & { runId: string }> {
  const saved = options.resumeId
    ? database.teamOptimizerCheckpoints.get(options.resumeId)
    : undefined
  if (
    options.resumeId &&
    saved?.version !== 2 &&
    saved?.version !== 3 &&
    saved?.version !== 4 &&
    saved?.version !== 5
  )
    throw new Error('Constructive search checkpoint not found')
  if (
    saved &&
    ((saved.version !== 2 &&
      saved.version !== 3 &&
      saved.version !== 4 &&
      saved.version !== 5) ||
      saved.teamId !== teamId ||
      JSON.stringify(saved.config) !==
        JSON.stringify({ objective, constraints }) ||
      (options.algorithm !== undefined &&
        saved.algorithm !== options.algorithm))
  )
    throw new Error('Saved search does not match the requested settings')
  const previous =
    saved?.version === 2 ||
    saved?.version === 3 ||
    saved?.version === 4 ||
    saved?.version === 5
      ? saved
      : undefined
  const algorithm =
    previous?.algorithm ?? options.algorithm ?? 'constructive-regions-v2'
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
      version:
        previous?.version ??
        (algorithm === 'constructive-regions-v1'
          ? 2
          : algorithm === 'constructive-regions-v2'
            ? 3
            : algorithm === 'constructive-regions-v3'
              ? 4
              : 5),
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
    if (!runId) {
      runId = database.teamOptimizerCheckpoints.new(checkpoint)
      if (!runId)
        throw new Error('Failed to create constructive search checkpoint')
    } else if (!database.teamOptimizerCheckpoints.set(runId, checkpoint)) {
      throw new Error('Failed to update constructive search checkpoint')
    }
    return runId
  }

  try {
    for await (const event of runConstructiveTeamSearch(
      database,
      teamId,
      objective,
      constraints,
      {
        ...options,
        resume: previous?.state,
        algorithm,
      }
    )) {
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
