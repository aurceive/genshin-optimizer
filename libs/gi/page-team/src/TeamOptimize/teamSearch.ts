import { searchTeamOffThread } from '@genshin-optimizer/gi/ui'
import { useSyncExternalStore } from 'react'
import { createFinishAlert } from './finishAlert'
import { createTeamSearchStore, type TeamSearchRun } from './searchStore'

/** The app's only team search. */
export const teamSearchStore = createTeamSearchStore(
  ({ database, teamId, config, threads, signal }) =>
    searchTeamOffThread(database, teamId, config, { threads, signal })
)

/** The bell beside the button that starts the search. */
export const finishAlert = createFinishAlert(teamSearchStore)
export const useFinishAlert = () =>
  useSyncExternalStore(finishAlert.subscribe, finishAlert.isOn)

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
