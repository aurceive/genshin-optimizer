import {
  runPersistedConstructiveTeamSearch,
  runTeamSearchInWorkers,
} from '@genshin-optimizer/gi/ui'
import { useSyncExternalStore } from 'react'
import { createTeamSearchStore, type TeamSearchRun } from './searchStore'

/** The app's only team search: in worker threads, saved in the database. */
export const teamSearchStore = createTeamSearchStore(
  ({ database, teamId, config, resume, threads, signal, onStarts }) =>
    runPersistedConstructiveTeamSearch(
      database,
      teamId,
      config.objective,
      config.constraints,
      {
        signal,
        resumeId: resume?.runId,
        search: (db, id, target, limits, options) =>
          runTeamSearchInWorkers(db, id, target, limits, {
            signal: options.signal,
            resume: options.resume,
            threads,
            onStarts,
          }),
      }
    )
)

/**
 * A part of the search's state; the component renders again only when the
 * selected value changes, so `select` must not build a new object.
 */
export function useTeamSearch<T>(
  select: (run: TeamSearchRun | undefined) => T
): T {
  return useSyncExternalStore(teamSearchStore.subscribe, () =>
    select(teamSearchStore.get())
  )
}
