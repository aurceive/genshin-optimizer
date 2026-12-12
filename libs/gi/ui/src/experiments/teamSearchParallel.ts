import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamSearchWorker } from './createTeamSearchWorker.mjs'
import type { TeamTargetSpec } from './teamCandidate'
import {
  createStartRecords,
  LOCAL_SEARCH_MS,
  needsStartingRecord,
} from './teamConstructiveSearch'
import type { RegionSearchEvent, RegionSearchOptions } from './teamRegionSearch'
import type { SearchAssignment } from './teamSearchTypes'
import type {
  TeamSearchCommand,
  TeamSearchProblem,
  TeamSearchReply,
} from './teamSearchWorkerHost'

/** The part of `Worker` the search uses. */
export type TeamSearchPort = {
  postMessage: (command: TeamSearchCommand) => void
  terminate: () => void
  onmessage: ((event: MessageEvent<TeamSearchReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

/** State of the search for a starting record, before the regions begin. */
export type TeamSearchStarts = {
  /** False while the threads are still building the problem. */
  prepared: boolean
  finished: number
  /** Finished starts that ended in the best value. */
  agreement: number
  best?: { objective: number; feasible: boolean }
}

/** Time a thread gets to report after its own deadline has passed. */
const GRACE_MS = 5_000
/** More threads do not help: the search ends once three starts agree. */
const MAX_START_THREADS = 4

/** The thread that runs the covering search; the others run starts. */
const REGIONS = 0

type Message =
  | { from: number; reply: TeamSearchReply }
  | { from: 'abort' | 'timeout' }

/**
 * The constructive search off this thread: one worker runs the covering
 * search, the others run independent starts of the local search in parallel
 * until enough of them agree. Yields the same events as
 * `runConstructiveTeamSearch`; a run stopped before its first record yields
 * nothing.
 */
export async function* runTeamSearchInWorkers(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[],
  options: Pick<
    RegionSearchOptions,
    'maxRegions' | 'progressEvery' | 'signal' | 'resume'
  > & {
    /** Threads to use; the starts get all but one, at least one. */
    threads: number
    localSearchMs?: number
    onStarts?: (starts: TeamSearchStarts) => void
    createWorker?: () => TeamSearchPort
  }
): AsyncGenerator<RegionSearchEvent> {
  const { signal } = options
  const createWorker: () => TeamSearchPort =
    options.createWorker ?? createTeamSearchWorker
  const aborted = () => !!signal?.aborted
  if (aborted()) return
  const good = database.exportGOOD()
  delete good.teamOptimizerCheckpoints
  const problem: TeamSearchProblem = {
    database: good,
    teamId,
    objective,
    constraints,
  }

  const inbox: Message[] = []
  let wake: (() => void) | undefined
  const push = (message: Message) => {
    inbox.push(message)
    wake?.()
  }
  async function next() {
    while (!inbox.length)
      await new Promise<void>((resolve) => {
        wake = resolve
      })
    const message = inbox.shift()!
    if ('reply' in message && message.reply.reply === 'error')
      throw new Error(message.reply.message)
    return message
  }
  // Threads load one after another: in development each fetches thousands of
  // modules, and loading all at once exhausts the browser's connections.
  const workers = new Map<number, TeamSearchPort>()
  let toLaunch: number[] = []
  function launchNext() {
    const id = toLaunch.shift()
    if (id === undefined) return
    const worker = createWorker()
    workers.set(id, worker)
    worker.onmessage = ({ data }) => {
      if (data.reply === 'loaded') launchNext()
      else push({ from: id, reply: data })
    }
    worker.onerror = (event) =>
      push({
        from: id,
        reply: {
          reply: 'error',
          message: event.message || 'A search thread failed to start',
        },
      })
    worker.postMessage({
      command: 'prepare',
      problem,
      regions: id === REGIONS,
    })
  }
  const onAbort = () => push({ from: 'abort' })
  signal?.addEventListener('abort', onAbort)
  let timer: ReturnType<typeof setTimeout> | undefined

  async function findSeeds(ms: number): Promise<SearchAssignment[]> {
    const count = Math.min(MAX_START_THREADS, Math.max(1, options.threads - 1))
    // the region thread early, so it is ready when the starts are done
    toLaunch = [
      1,
      REGIONS,
      ...Array.from({ length: count - 1 }, (_, i) => i + 2),
    ]
    launchNext()
    const records = createStartRecords<SearchAssignment>()
    let deadline: number | undefined
    let seed = 0
    let active = 0
    const report = () =>
      options.onStarts?.({
        prepared: deadline !== undefined,
        finished: records.finished,
        agreement: records.agreement,
        best: records.best && {
          objective: records.best.value.objective,
          feasible: records.best.value.deficit === 0,
        },
      })
    report()
    function assign(worker: number) {
      const left = deadline! - performance.now()
      if (left <= 0) return
      active++
      workers
        .get(worker)!
        .postMessage({ command: 'start', seed: seed++, ms: left })
    }
    while (!records.done && !aborted()) {
      const message = await next()
      if (!('reply' in message)) break // aborted or out of time
      const { from, reply } = message
      if (from === REGIONS) continue // the region thread is ready and waits
      if (reply.reply === 'prepared') {
        if (!reply.starts) break
        if (deadline === undefined) {
          deadline = performance.now() + ms
          timer = setTimeout(() => push({ from: 'timeout' }), ms + GRACE_MS)
        }
        assign(from)
      } else if (reply.reply === 'record')
        records.record(reply.team, reply.value)
      else if (reply.reply === 'startDone') {
        active--
        if (reply.complete) records.finish(reply.value)
        if (!records.done) assign(from)
        if (!active) break
      }
      report()
    }
    clearTimeout(timer)
    toLaunch = []
    for (const [id, worker] of workers)
      if (id !== REGIONS) {
        worker.terminate()
        workers.delete(id)
      }
    // late messages of the stopped threads
    const kept = inbox.filter(({ from }) => from === REGIONS)
    inbox.splice(0, inbox.length, ...kept)
    const best = records.best
    return best?.value.deficit === 0 ? [best.team] : []
  }

  try {
    const ms = options.localSearchMs ?? LOCAL_SEARCH_MS
    const seeds =
      ms > 0 && needsStartingRecord(options.resume) ? await findSeeds(ms) : []
    if (aborted() && !seeds.length) return
    if (!workers.has(REGIONS)) {
      toLaunch = [REGIONS]
      launchNext()
    }
    const regions = workers.get(REGIONS)!
    if (aborted()) regions.postMessage({ command: 'cancel' })
    regions.postMessage({
      command: 'regions',
      seeds,
      resume: options.resume,
      maxRegions: options.maxRegions,
      progressEvery: options.progressEvery,
    })
    for (;;) {
      const message = await next()
      if (!('reply' in message)) {
        if (message.from === 'abort') regions.postMessage({ command: 'cancel' })
        continue
      }
      if (message.reply.reply !== 'event') continue
      const { event } = message.reply
      // a slow consumer needs only the newest progress
      if (
        event.kind === 'progress' &&
        inbox.some((later) => 'reply' in later && later.reply.reply === 'event')
      )
        continue
      yield event
      if (event.kind === 'finished') return
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    for (const worker of workers.values()) worker.terminate()
  }
}
