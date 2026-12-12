import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { createTeamSearchWorker } from './createTeamSearchWorker.mjs'
import type { TeamTargetSpec } from './teamCandidate'
import { createStartRecords, type TeamEnvelope } from './teamConstructiveSearch'
import {
  extremeBound,
  FRONTIER_LIMIT,
  improvementThreshold,
  type RegionSearchCounts,
  type RegionSearchEvent,
  type RegionSearchState,
  UNKNOWN_BOUND,
} from './teamRegionSearch'
import type { SearchRegion } from './teamSearchSpace'
import type {
  RegionSlice,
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

/** Progress of the independent starts of the local search. */
export type TeamSearchStarts = {
  /** False while the threads are still building the problem. */
  prepared: boolean
  finished: number
  /** Finished starts that ended in the best value. */
  agreement: number
  best?: { objective: number; feasible: boolean }
}

/** Starts run at once while there is no agreement; three must agree. */
const MAX_STARTS = 4
/**
 * For this long the front search with a start beside it, or else the starts
 * looking for a record, have the processor to themselves: more busy threads
 * than cores slow them down by half or more, and the fronts usually leave
 * nothing for the others. What takes longer than this may never end, so then
 * the regions go on beside it.
 */
const ALONE_MS = 60_000
/**
 * Starts without a better team after which regions go first even without
 * agreement: the starts may be unable to reach a team the regions found.
 */
const FRUITLESS_STARTS = 10
/**
 * Once the starts agree, they go on with this share of the regions' time: a
 * search may run for hours, and only another start can find a team that the
 * first ones all missed while the regions are still far from it.
 */
const START_SHARE = 0.1
/**
 * Regions go to a thread for this long. While regions are opened the slices
 * are short: threads then stay close to the highest bound overall, and all of
 * them soon have something to do. Closing them needs no such coordination.
 */
const OPENING_MS = 50
const CLOSING_MS = 500
/**
 * The most regions one thread gets at a time: enough to fill its slice even
 * when each is soon decided, since it picks the best of them first anyway.
 */
const SLICE_REGIONS = 32
const PROGRESS_EVERY_MS = 500

type Job =
  | { kind: 'start'; since: number }
  | { kind: 'fronts' }
  | { kind: 'envelope' }
  | {
      kind: 'regions'
      since: number
      frontier: SearchRegion[]
      bounds: number[]
    }

type Message =
  | { from: number; reply: TeamSearchReply }
  | { from: 'abort' | 'timer' }

/**
 * The constructive search off this thread, until it is exhausted or stopped.
 * This thread keeps the open regions and the best team; every worker asks for
 * one job at a time: a start of the local search, the front search or a slice
 * of the region search. A new best team from any of them helps all others.
 *
 * A single thread searches the fronts, which usually settles the whole problem
 * in seconds, with one start beside it that may find a record sooner. If that
 * takes long or fails, more starts and the regions follow. The regions exclude
 * teams by comparing them with a good record, so the starts go before them.
 * They are the fallback for problems that the fronts cannot decide, and the
 * part of the search that can be saved: regions that a thread is working on
 * count as still open in a saved state.
 */
export async function* runTeamSearchInWorkers(
  database: ArtCharDatabase,
  teamId: string,
  objective: TeamTargetSpec,
  constraints: { target: TeamTargetSpec; minimum: number }[],
  options: {
    threads: number
    signal?: AbortSignal
    resume?: RegionSearchState
    frontierLimit?: number
    /** Replaces `ALONE_MS`. */
    aloneMs?: number
    onStarts?: (starts: TeamSearchStarts) => void
    createWorker?: () => TeamSearchPort
  }
): AsyncGenerator<RegionSearchEvent> {
  const {
    signal,
    resume,
    frontierLimit = FRONTIER_LIMIT,
    aloneMs = ALONE_MS,
  } = options
  const threads = Math.max(1, options.threads)
  const createWorker: () => TeamSearchPort =
    options.createWorker ?? createTeamSearchWorker
  if (signal?.aborted) return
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
  const workers: TeamSearchPort[] = []
  function launch() {
    const id = workers.length
    const worker = createWorker()
    workers.push(worker)
    worker.onmessage = ({ data }) => {
      if (data.reply !== 'loaded') push({ from: id, reply: data })
      else if (workers.length < threads) launch()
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
      ...(id === 0 && { initial: { resume } }),
    })
  }

  let state: RegionSearchState | undefined
  const jobs = new Map<number, Job>()
  const idle = new Set<number>()

  // --- starts
  const records = createStartRecords<unknown>()
  /** The best team that the calculator confirmed. */
  let best = resume?.best
  if (best) records.record(undefined, scoreOf(best))
  /** A resumed search already has its starts behind it, until proven wrong. */
  let settled = !!best
  let canStart = false
  /** Starts finished since the best team last changed. */
  let fruitless = 0
  let seed = 0
  let startMs = 0
  let regionMs = 0
  const activeStarts = () =>
    [...jobs.values()].filter(({ kind }) => kind === 'start').length
  const reportStarts = () =>
    options.onStarts?.({
      prepared: idle.size + jobs.size > 0,
      finished: records.finished,
      agreement: records.agreement,
      ...(records.best && {
        best: {
          objective: records.best.value.objective,
          feasible: records.best.value.deficit === 0,
        },
      }),
    })

  // --- fronts
  /** Undefined until a thread searches them. */
  let fronts: 'searching' | 'proven' | 'undecided' | undefined
  /** What the front search knows about every team it has not seen. */
  let frontsLimit = Number.POSITIVE_INFINITY

  // --- regions
  let envelope: { value?: TeamEnvelope } | undefined
  const hasEnvelope = new Set<number>()
  function close(kind: 'checked' | 'excluded', size: bigint) {
    const accounting = state!.accounting!
    state!.accounting = {
      ...accounting,
      [kind]: (BigInt(accounting[kind]) + size).toString(),
      remaining: (BigInt(accounting.remaining) - size).toString(),
    }
  }
  /** Takes the team if it beats the best one, and closes what it beats. */
  function improve(team: NonNullable<RegionSearchState['best']>): boolean {
    if (
      !team.evaluation.feasible ||
      !Number.isFinite(team.evaluation.objective) ||
      (best && team.evaluation.objective <= best.evaluation.objective)
    )
      return false
    best = team
    settled = false
    fruitless = 0
    closeBeaten()
    for (const [id, { kind }] of jobs)
      if (kind === 'fronts')
        workers[id].postMessage({
          command: 'newRecord',
          record: team.evaluation.objective,
        })
    return true
  }
  function closeBeaten() {
    if (!state || !best) return
    state.best = best
    const threshold = improvementThreshold(best.evaluation.objective)
    const open = state.bounds!.map((bound) => bound > threshold)
    let closed = BigInt(0)
    state.frontier.forEach((region, i) => {
      if (!open[i]) closed += sizeOf(region)
    })
    if (!closed) return
    close('excluded', closed)
    state.frontier = state.frontier.filter((_, i) => open[i])
    state.bounds = state.bounds!.filter((_, i) => open[i])
  }
  /** The fronts have excluded every team that beats the best one. */
  function closeAll() {
    jobs.clear()
    close('excluded', BigInt(state!.accounting!.remaining))
    state!.frontier = []
    state!.bounds = []
  }
  function merge(slice: RegionSlice) {
    close('checked', BigInt(slice.checked))
    close('excluded', BigInt(slice.excluded))
    state!.counts = addCounts(state!.counts, slice.counts)
    state!.frontier.push(...slice.frontier)
    state!.bounds!.push(...slice.bounds)
  }
  const regionJobs = () =>
    [...jobs.values()].flatMap((job) => (job.kind === 'regions' ? [job] : []))
  /** The state as if the regions being searched had not been touched. */
  function snapshot(): RegionSearchState {
    const active = regionJobs()
    return {
      ...state!,
      counts: { ...state!.counts },
      frontier: [...state!.frontier, ...active.flatMap((j) => j.frontier)],
      bounds: [...state!.bounds!, ...active.flatMap((j) => j.bounds)].map(
        (bound) => Math.min(bound, frontsLimit)
      ),
    }
  }
  function takeRegions() {
    const { frontier, bounds } = state!
    const open =
      frontier.length +
      regionJobs().reduce((sum, job) => sum + job.frontier.length, 0)
    const closing = open >= frontierLimit
    const count = Math.min(
      SLICE_REGIONS,
      Math.ceil(frontier.length / (2 * threads))
    )
    const taken: { frontier: SearchRegion[]; bounds: number[] } = {
      frontier: [],
      bounds: [],
    }
    for (let k = 0; k < count; k++) {
      const i = extremeBound(bounds!, closing)
      taken.frontier.push(...frontier.splice(i, 1))
      taken.bounds.push(...bounds!.splice(i, 1))
    }
    return { ...taken, closing, ms: closing ? CLOSING_MS : OPENING_MS }
  }

  // --- jobs
  let aloneUntil = Number.POSITIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | undefined
  function leaveAlone(since: number) {
    aloneUntil = since + aloneMs
    // threads left idle until then are woken by a message
    clearTimeout(timer)
    timer = setTimeout(() => push({ from: 'timer' }), aloneMs + 1)
  }
  function assign(id: number) {
    const post = (command: TeamSearchCommand) =>
      workers[id].postMessage(command)
    const since = performance.now()
    const start = () => {
      if (!seed) leaveAlone(since)
      jobs.set(id, { kind: 'start', since })
      post({ command: 'start', seed: seed++ })
    }
    const starts = activeStarts()
    const searching =
      canStart && !settled && !records.done && fruitless < FRUITLESS_STARTS
    if (canStart && !fronts) {
      fronts = 'searching'
      leaveAlone(since)
      jobs.set(id, { kind: 'fronts' })
      post({ command: 'fronts', record: best?.evaluation.objective })
    } else if (searching && !starts) start()
    else if (fronts === 'searching' && since < aloneUntil) return false
    else if (
      !envelope &&
      ![...jobs.values()].some(({ kind }) => kind === 'envelope')
    ) {
      jobs.set(id, { kind: 'envelope' })
      post({ command: 'envelope' })
    } else if (searching && starts < MAX_STARTS) start()
    else if (!envelope || !state?.frontier.length) return false
    else if (searching && starts && since < aloneUntil) return false
    else if (canStart && !starts && startMs < START_SHARE * regionMs) start()
    else {
      const { ms, closing, ...regions } = takeRegions()
      jobs.set(id, { kind: 'regions', since, ...regions })
      post({
        command: 'regions',
        ...regions,
        ...(!hasEnvelope.has(id) && { envelope: envelope.value }),
        best,
        closing,
        ms,
      })
      hasEnvelope.add(id)
    }
    return true
  }

  /** Books a reply; true when it brought a new best team. */
  function receive(from: number, reply: TeamSearchReply): boolean {
    const job = jobs.get(from)
    const finish = () => {
      jobs.delete(from)
      idle.add(from)
    }
    switch (reply.reply) {
      case 'prepared': {
        canStart ||= reply.starts
        finish()
        if (!reply.initial) return false
        state = { ...reply.initial }
        state.bounds ??= state.frontier.map(() => UNKNOWN_BOUND)
        closeBeaten()
        return !!best
      }
      case 'record': {
        records.record(undefined, reply.value)
        return improve({ assignment: reply.team, evaluation: reply.evaluation })
      }
      case 'startDone':
        records.finish(reply.value)
        fruitless++
        if (job?.kind === 'start') startMs += performance.now() - job.since
        finish()
        return false
      case 'frontsLimit':
        frontsLimit = Math.min(frontsLimit, reply.limit)
        return false
      case 'frontsDone':
        fronts = reply.proven ? 'proven' : 'undecided'
        finish()
        return false
      case 'envelope':
        envelope = { value: reply.envelope }
        hasEnvelope.add(from)
        finish()
        return false
      case 'regionsDone': {
        if (job?.kind === 'regions') regionMs += performance.now() - job.since
        finish()
        merge(reply.result)
        const found = reply.result.best
        const improved = !!found && improve(found)
        if (improved) records.record(undefined, scoreOf(found))
        // the slice may have kept regions that a newer record beats
        else closeBeaten()
        return improved
      }
      default:
        return false
    }
  }

  const onAbort = () => push({ from: 'abort' })
  signal?.addEventListener('abort', onAbort)
  let reported = Number.NEGATIVE_INFINITY
  try {
    reportStarts()
    launch()
    let stopping = false
    for (;;) {
      const message = await next()
      if (message.from === 'abort') stopping = true
      else if ('reply' in message) {
        const improved = receive(message.from, message.reply)
        if (!['regionsDone', 'frontsLimit'].includes(message.reply.reply))
          reportStarts()
        if (state && improved && !stopping) {
          yield { kind: 'incumbent', state: snapshot() }
          reported = performance.now()
        }
      }
      if (stopping) {
        // a team found before the problem had a state is worth the short wait
        if (!state && best) continue
        if (state && (best || state.counts.regions))
          yield { kind: 'finished', state: snapshot(), reason: 'cancelled' }
        return
      }
      if (state && fronts === 'proven') closeAll()
      if (state && !state.frontier.length && !regionJobs().length) {
        yield { kind: 'finished', state: snapshot(), reason: 'exhausted' }
        return
      }
      for (const id of [...idle]) if (assign(id)) idle.delete(id)
      if (
        state?.counts.regions &&
        performance.now() - reported > PROGRESS_EVERY_MS
      ) {
        yield { kind: 'progress', state: snapshot() }
        reported = performance.now()
      }
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    for (const worker of workers) worker.terminate()
  }
}

const scoreOf = ({ evaluation }: NonNullable<RegionSearchState['best']>) => ({
  deficit: 0,
  objective: evaluation.objective,
})

const sizeOf = (region: SearchRegion) =>
  region.reduce((size, [from, to]) => size * BigInt(to - from), BigInt(1))

function addCounts(
  a: RegionSearchCounts,
  b: RegionSearchCounts
): RegionSearchCounts {
  const sum = { ...a }
  for (const key of Object.keys(b) as (keyof RegionSearchCounts)[])
    sum[key] =
      key === 'maxFixed'
        ? Math.max(a.maxFixed, b.maxFixed)
        : (a[key] ?? 0) + (b[key] ?? 0)
  return sum
}
