import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamSearchWorker } from './createTeamSearchWorker.mjs'
import { TeamTargetValueError } from './problem'
import {
  exportSearchDatabase,
  type TeamSearchProgress,
  type TeamSearchSpec,
} from './searchTeam'
import type { TeamSearchCommand, TeamSearchReply } from './searchTeamHost'

/** The part of `Worker` that is used here. */
export type TeamSearchPort = {
  postMessage: (command: TeamSearchCommand) => void
  terminate: () => void
  onmessage: ((event: MessageEvent<TeamSearchReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

/**
 * `searchTeam` in a worker, which starts the search threads itself. Preparing
 * the search and computing every new team take the calculator up to a second,
 * and the threads exchange many builds; here that would freeze the page.
 */
export async function* searchTeamOffThread(
  database: ArtCharDatabase,
  teamId: string,
  config: TeamSearchSpec,
  {
    threads,
    signal,
    createWorker = createTeamSearchWorker,
  }: {
    threads?: number
    signal?: AbortSignal
    createWorker?: () => TeamSearchPort
  } = {}
): AsyncGenerator<TeamSearchProgress, void> {
  const inbox: TeamSearchReply[] = []
  let wake: (() => void) | undefined
  const push = (reply: TeamSearchReply) => {
    inbox.push(reply)
    wake?.()
  }
  const worker = createWorker()
  worker.onmessage = ({ data }) => push(data)
  worker.onerror = (event) =>
    push({
      reply: 'error',
      message: event.message || 'The search failed to start',
    })
  const stop = () => worker.postMessage({ command: 'stop' })
  try {
    worker.postMessage({
      command: 'search',
      database: exportSearchDatabase(database),
      teamId,
      config,
      threads,
    })
    signal?.addEventListener('abort', stop)
    if (signal?.aborted) stop()
    let last: TeamSearchProgress | undefined
    for (;;) {
      while (!inbox.length)
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      const reply = inbox.shift()!
      if (reply.reply === 'done' || reply.reply === 'compiled') return
      if (reply.reply === 'error')
        throw reply.target
          ? new TeamTargetValueError(reply.target)
          : new Error(reply.message)
      const best = reply.progress.best ?? last?.best
      const curve = reply.progress.curve ?? last?.curve
      last = {
        ...reply.progress,
        ...(best && { best }),
        ...(curve && { curve }),
      }
      yield last
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    worker.terminate()
  }
}
