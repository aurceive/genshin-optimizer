import type { TeamTargetRef } from '@genshin-optimizer/gi/db'
import { useDatabase } from '@genshin-optimizer/gi/db-ui'
import {
  compileUpgradeOffThread,
  type UpgradeTarget,
} from '@genshin-optimizer/gi/ui'
import { useEffect, useMemo, useState } from 'react'
import { targetSpec } from '../../../TeamOptimize/targets'

type State = { key?: string; target?: UpgradeTarget; error?: string }

/**
 * The team target for the artifacts of one member; without a reference to one,
 * nothing. `teamData` is only watched: it changes with the builds of the team.
 */
export function useTeamUpgradeTarget(
  teamId: string,
  teamCharId: string,
  ref: TeamTargetRef | undefined,
  teamData: unknown
): Omit<State, 'key'> & { pending: boolean } {
  const database = useDatabase()
  const [state, setState] = useState<State>({})
  // a string, so that it is equal for equal targets
  const key = useMemo(() => {
    const spec = ref && targetSpec(database, teamId, ref)
    return spec && JSON.stringify([teamId, teamCharId, spec])
  }, [database, teamId, teamCharId, ref, teamData])
  useEffect(() => {
    if (!key || !teamData) return
    return compileUpgradeOffThread(
      database,
      teamId,
      teamCharId,
      JSON.parse(key)[2],
      {
        onDone: (target) => setState({ key, target }),
        onError: (error) => setState({ key, error }),
      }
    )
  }, [database, teamId, teamCharId, key, teamData])
  if (!key) return { pending: false }
  if (state.key !== key) return { pending: true }
  const { target, error } = state
  return { target, error, pending: false }
}
