import { BOUND_TOLERANCE } from './bounds.js'
import type { FrontResult, FrontWork, SearchStage } from './frontSearch.js'
import {
  reachesMinima,
  type Team,
  type TeamProblem,
  type TeamValue,
} from './problem.js'
import type { SearchCommand, SearchReply } from './searchHost.js'
import { createStarts } from './starts.js'

/** The part of `Worker` the search uses. */
export type SearchPort = {
  postMessage: (command: SearchCommand) => void
  terminate: () => void
  onmessage: ((event: MessageEvent<SearchReply>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
}

export type TeamSearchStatus =
  | 'running'
  /** No team beats the best one, or no team reaches the minima. */
  | 'proven'
  /** The best team found, but it could not be proven. */
  | 'unproven'
  | 'stopped'

export type TeamSearchEvent = {
  status: TeamSearchStatus
  best?: { team: Team; value: TeamValue }
  /** No team exceeds this. */
  limit?: number
  /** While the fronts are searched. */
  stage?: SearchStage
}

export type TeamSearchOptions = {
  /**
   * The values of a team by the calculator, which decides what a team is
   * worth; undefined for one that is not allowed. Throws where it has none.
   */
  verify: (team: Team) => TeamValue | undefined
  /** An allowed team that reaches the minima; the search starts from it. */
  known?: Team
  threads?: number
  signal?: AbortSignal
  /** Starts a thread that passes its messages to a `createSearchHost`. */
  createWorker: () => SearchPort
  /** Replaces `QUIET_MS`. */
  quietMs?: number
}

/** Starts run at once when only they are left. */
const MAX_STARTS = 4
/**
 * Parts per thread that shared work is cut into: plans take very different
 * times, so threads that are done early find more to do.
 */
const PARTS_PER_THREAD = 8
const LIMIT_EVERY_MS = 500
/** Without the fronts, the search ends when no better team shows up this long. */
const QUIET_MS = 30_000

type Message =
  | { from: number; reply: SearchReply }
  | { from: 'abort' | 'quiet' }

/**
 * Finds the best team and proves it, off this thread.
 *
 * One worker searches the fronts, which finds and proves the best team. It
 * gives the work that takes long to all threads. Another worker runs the local
 * search beside it: it may have a first team sooner, and a good team makes the
 * fronts smaller. If the fronts give up,
 * several starts of the local search have the last word, until they agree or
 * find nothing better for a while.
 *
 * The workers know the targets as folded formulas. Every team is computed again
 * by the calculator before it is reported; should the two disagree, the search
 * fails rather than prove something about the wrong formula.
 */
export async function* solveTeam(
  problem: TeamProblem,
  options: TeamSearchOptions
): AsyncGenerator<TeamSearchEvent, void> {
  const { verify, signal, createWorker } = options
  const threads = Math.max(1, options.threads ?? 2)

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
    return inbox.shift()!
  }

  const starts = createStarts()
  let best: TeamSearchEvent['best']
  /** The best team of the workers that the calculator has not seen. */
  let candidate: TeamSearchEvent['best']
  let limit = Number.POSITIVE_INFINITY
  let fronts = 'searching' as 'searching' | 'proven' | 'undecided'
  let seed = 0
  let stage: SearchStage | undefined

  const workers: SearchPort[] = []
  /** What each worker is doing; undefined once it is free. */
  const jobs: ('prepare' | 'fronts' | 'work' | 'start' | undefined)[] = []
  /** How many parts are in the piece of the shared work that each worker does. */
  const plansOf: number[] = []
  /** Work that the front search waits for. */
  let shared:
    | { parts: FrontWork[]; left: number; results: FrontResult[] }
    | undefined
  /** Tells parts of the current work from those of work that was given up. */
  let sharedId = 0
  function launch() {
    const id = workers.length
    const worker = createWorker()
    workers.push(worker)
    jobs.push('prepare')
    worker.onmessage = ({ data }) => push({ from: id, reply: data })
    worker.onerror = (event) =>
      push({
        from: id,
        reply: {
          reply: 'error',
          message: event.message || 'A search thread failed to start',
        },
      })
    worker.postMessage({ command: 'prepare', problem })
  }
  /** Gives the free workers something to do and starts those needed. */
  function assign() {
    const record = best?.value.objective
    let running = jobs.filter((job) => job === 'start').length
    const wantsStart = (most: number) => !starts.done && running < most
    const isSearching = fronts === 'searching'
    const first = isSearching ? Math.min(1, threads - 1) : MAX_STARTS
    // with minima a start takes long, and shared work would wait for it
    const idle = isSearching && problem.minima.length ? first : MAX_STARTS
    const start = (id: number) => {
      running++
      jobs[id] = 'start'
      workers[id].postMessage({
        command: 'start',
        seed: seed++,
        best: best?.team,
      })
    }
    jobs.forEach((job, id) => {
      if (job) return
      if (!id && fronts === 'searching' && !shared) {
        jobs[id] = 'fronts'
        const share = threads > 1
        workers[id].postMessage({ command: 'fronts', record, share })
      } else if ((id || !isSearching) && wantsStart(first)) {
        // before shared work: a good team soon spares much of that
        start(id)
      } else if (shared?.parts.length) {
        jobs[id] = 'work'
        const work = shared.parts.shift()!
        plansOf[id] = work.parts.length
        workers[id].postMessage({ command: 'work', id: sharedId, work, record })
      } else if ((id || !isSearching) && wantsStart(idle)) {
        start(id)
      }
    })
    const preparing = jobs.filter((job) => job === 'prepare').length
    const wanted =
      (shared?.parts.length ?? 0) + (wantsStart(first) ? 1 : 0) - preparing
    for (let i = 0; i < wanted && workers.length < threads; i++) launch()
  }
  /** The front search goes on with what became of the work it gave away. */
  function finishShared(results: FrontResult[] | undefined) {
    shared = undefined
    sharedId++
    jobs[0] = 'fronts'
    workers[0].postMessage({ command: 'results', results })
  }
  function receive(from: number, reply: SearchReply) {
    switch (reply.reply) {
      case 'prepared':
        jobs[from] = undefined
        return
      case 'team': {
        const { objective } = reply.value
        starts.record({ deficit: 0, objective })
        const known = candidate ?? best
        if (!known || objective > known.value.objective) candidate = reply
        return
      }
      case 'limit':
        limit = Math.min(limit, reply.limit)
        return
      case 'stage':
        stage = reply.stage
        return
      case 'share': {
        const { work } = reply
        const count = Math.min(work.parts.length, threads * PARTS_PER_THREAD)
        const parts = Array.from(
          { length: count },
          (_, i) =>
            ({
              ...work,
              parts: work.parts.filter((_, k) => k % count === i),
            }) as FrontWork
        )
        shared = { parts, left: count, results: [] }
        // until then this worker takes a part like the others
        jobs[from] = undefined
        return
      }
      case 'workDone':
        // the front search may have gone on in this worker already
        if (jobs[from] === 'work') jobs[from] = undefined
        if (!shared || reply.id !== sharedId) return
        if (!reply.results) return finishShared(undefined)
        for (const result of reply.results) shared.results.push(result)
        if (stage?.done !== undefined)
          stage = { ...stage, done: stage.done + plansOf[from] }
        if (!--shared.left) finishShared(shared.results)
        return
      case 'startDone':
        starts.finish(reply.value, reply.fresh)
        jobs[from] = undefined
        return
      case 'frontsDone':
        fronts = reply.proven ? 'proven' : 'undecided'
        jobs[from] = undefined
        return
      case 'error':
        throw new Error(reply.message)
    }
  }
  /** Has the candidate computed by the calculator; true if it is the best. */
  function settle(): boolean {
    if (!candidate) return false
    const { team, value } = candidate
    candidate = undefined
    const exact = verify(team)
    if (!exact || !agrees(exact, value) || !reaches(exact))
      throw new Error('The calculator disagrees with the folded targets')
    best = { team, value: exact }
    if (fronts === 'searching' && jobs[0] !== 'prepare')
      workers[0].postMessage({ command: 'record', objective: exact.objective })
    return true
  }
  const reaches = ({ constraints }: TeamValue) =>
    reachesMinima(constraints, problem.minima)
  const event = (status: TeamSearchStatus): TeamSearchEvent => {
    // the limit of the open part; the best team may be above it
    const top = best ? Math.max(limit, best.value.objective) : limit
    return {
      status,
      ...(best && { best }),
      ...(status === 'running' && fronts === 'searching' && stage && { stage }),
      ...(status !== 'proven' && Number.isFinite(top) && { limit: top }),
    }
  }

  if (options.known) {
    const { known: team } = options
    const value = verify(team)
    if (!value || !reaches(value))
      throw new Error('The known team is not allowed')
    best = { team, value }
    starts.record({ deficit: 0, objective: value.objective })
  }

  let quiet = false
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Ends the search unless it is called again before long. */
  function expectBetter() {
    clearTimeout(timer)
    quiet = false
    timer = setTimeout(
      () => push({ from: 'quiet' }),
      options.quietMs ?? QUIET_MS
    )
  }

  const onAbort = () => push({ from: 'abort' })
  signal?.addEventListener('abort', onAbort)
  try {
    if (signal?.aborted) {
      yield event('stopped')
      return
    }
    // an empty slot leaves no team to find
    if (problem.members.some(({ slots }) => slots.some((s) => !s.length))) {
      yield event('proven')
      return
    }
    launch()
    let reported: { at: number; limit: number; stage?: SearchStage } | undefined
    for (;;) {
      const message = await next()
      const stopping = signal?.aborted || message.from === 'abort'
      if ('reply' in message) receive(message.from, message.reply)
      else if (message.from === 'quiet') quiet = true
      // of several teams at once only the last one is worth computing
      if (inbox.length && !stopping) continue
      const improved = settle()
      if (stopping) {
        yield event('stopped')
        return
      }
      if (fronts === 'proven') {
        yield event('proven')
        return
      }
      assign()
      if (fronts === 'undecided') {
        if (improved || !timer) expectBetter()
        if (quiet || !jobs.some((job) => job)) {
          yield event('unproven')
          return
        }
      }
      const now = performance.now()
      if (
        !reported ||
        improved ||
        ((limit !== reported.limit || stage !== reported.stage) &&
          now - reported.at > LIMIT_EVERY_MS)
      ) {
        yield event('running')
        reported = { at: now, limit, stage }
      }
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    for (const worker of workers) worker.terminate()
  }
}

/** Whether both are the same up to rounding far below the proof's tolerance. */
function agrees(a: TeamValue, b: TeamValue): boolean {
  const close = (x: number, y: number) =>
    Math.abs(x - y) <= BOUND_TOLERANCE * Math.max(1, Math.abs(x), Math.abs(y))
  return (
    close(a.objective, b.objective) &&
    a.constraints.length === b.constraints.length &&
    a.constraints.every((value, i) => close(value, b.constraints[i]))
  )
}
