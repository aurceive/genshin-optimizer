import type {
  ArtCharDatabase,
  TeamOptimizerCheckpoint,
} from '@genshin-optimizer/gi/db'
import type { TeamGraphTarget } from './teamDependencyGraph'
import type { SearchAssignment } from './teamNeighborhoodSearch'
import type { TeamOptimizerEvent } from './teamOptimizerExperiment'
import { runTeamOptimizerExperiment } from './teamOptimizerExperiment'

export async function* runPersistedTeamOptimizerExperiment(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamGraphTarget,
  constraints: { target: TeamGraphTarget; minimum: number }[],
  options: {
    maxCandidates: number
    progressEvery: number
    includePairs?: boolean
    signal?: AbortSignal
    initial?: SearchAssignment
    expectedFingerprint?: string
  }
): AsyncGenerator<TeamOptimizerEvent & { runId: string }> {
  const started = performance.now()
  let runId: string | undefined
  let last: TeamOptimizerEvent | undefined
  let terminal = false
  let hasInitial = false
  let firstImprovementMs: number | undefined

  function save(
    event: TeamOptimizerEvent,
    status: TeamOptimizerCheckpoint['status'],
    failureMessage?: string
  ): string {
    const common = {
      version: 1 as const,
      teamId,
      inputFingerprint: event.inputFingerprint,
      algorithm: 'heuristic-neighborhood-v7',
      config: {
        objective,
        constraints,
        options: {
          maxCandidates: options.maxCandidates,
          progressEvery: options.progressEvery,
          includePairs: options.includePairs ?? false,
        },
      },
      bestAssignment: event.assignment,
      objective: event.evaluation.objective,
      constraintValues: event.evaluation.constraints,
      counts: event.counts,
      timestamp: Date.now(),
      elapsedMs: performance.now() - started,
      ...(firstImprovementMs === undefined ? {} : { firstImprovementMs }),
    }
    let checkpoint: TeamOptimizerCheckpoint
    if (status === 'failed') {
      if (!failureMessage) throw new Error('Failure message is required')
      checkpoint = { ...common, status, failureMessage }
    } else checkpoint = { ...common, status }
    if (!runId) {
      runId = database.teamOptimizerCheckpoints.new(checkpoint)
      if (!runId) throw new Error('Failed to create team optimizer checkpoint')
    } else if (!database.teamOptimizerCheckpoints.set(runId, checkpoint)) {
      throw new Error('Failed to update team optimizer checkpoint')
    }
    return runId
  }

  try {
    for await (const event of runTeamOptimizerExperiment(
      database,
      teamId,
      objective,
      constraints,
      options
    )) {
      last = {
        ...event,
        assignment: Object.fromEntries(
          Object.entries(event.assignment).map(([id, arts]) => [id, [...arts]])
        ),
        evaluation: {
          ...event.evaluation,
          constraints: [...event.evaluation.constraints],
        },
        counts: { ...event.counts },
      }
      if (event.kind === 'incumbent') {
        if (hasInitial && firstImprovementMs === undefined)
          firstImprovementMs = performance.now() - started
        hasInitial = true
      }
      if (event.kind === 'finished' && !event.reason)
        throw new Error('Finished search did not report a reason')
      const id = save(
        event,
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
          'Team optimizer failed and could not save its failure state'
        )
      }
    }
    throw error
  } finally {
    if (!terminal && runId && last) save(last, 'cancelled')
  }
}
