import type { ArtCharDatabase, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import type { UpgradeTarget } from './compile'
import { createTeamSearchWorker } from './createTeamSearchWorker.mjs'
import { exportSearchDatabase } from './searchTeam'
import type { TeamSearchPort } from './searchTeamOffThread'

/**
 * `compileUpgradeTarget` in a worker: a rotation takes it over a second. The
 * returned function stops it.
 */
export function compileUpgradeOffThread(
  database: ArtCharDatabase,
  teamId: string,
  teamCharId: string,
  target: TeamTargetSpec,
  {
    onDone,
    onError,
    createWorker = createTeamSearchWorker,
  }: {
    onDone: (target: UpgradeTarget) => void
    onError: (message: string) => void
    createWorker?: () => TeamSearchPort
  }
): () => void {
  const worker = createWorker()
  worker.onmessage = ({ data }) => {
    worker.terminate()
    if (data.reply === 'compiled') onDone(data.target)
    else if (data.reply === 'error') onError(data.message)
  }
  worker.onerror = ({ message }) => {
    worker.terminate()
    onError(message || 'The worker failed to start')
  }
  worker.postMessage({
    command: 'compileUpgrade',
    database: exportSearchDatabase(database),
    teamId,
    teamCharId,
    target,
  })
  return () => worker.terminate()
}
