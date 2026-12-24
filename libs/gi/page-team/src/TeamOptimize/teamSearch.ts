import { searchTeam } from '@genshin-optimizer/gi/ui'
import { useSyncExternalStore } from 'react'
import { createTeamSearchStore, type TeamSearchRun } from './searchStore'

/** The app's only team search. */
export const teamSearchStore = createTeamSearchStore(
  ({ database, teamId, config, start, threads, signal }) =>
    searchTeam(database, teamId, config, { threads, signal, start })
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
