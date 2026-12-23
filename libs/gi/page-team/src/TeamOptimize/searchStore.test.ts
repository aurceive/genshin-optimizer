import { teamFixture } from './fixture.test-util'
import { createTeamSearchStore, type TeamSearchRunner } from './searchStore'
import type { TeamSearchConfig } from './targets'

const event = { kind: 'progress', runId: 'run' } as never

/** A search that reports once and then waits to be stopped. */
const endless: TeamSearchRunner = async function* ({ signal }) {
  yield event
  if (signal.aborted) return
  await new Promise((resolve) =>
    signal.addEventListener('abort', resolve, { once: true })
  )
}

function setup(runner: TeamSearchRunner) {
  const { database, teamId } = teamFixture()
  const store = createTeamSearchStore(runner)
  const request = {
    database,
    teamId,
    config: {} as TeamSearchConfig,
    threads: 1,
  }
  return { database, teamId, store, request }
}

const finished = async (store: ReturnType<typeof createTeamSearchStore>) => {
  await vi.waitFor(() => expect(store.get()!.running).toBe(false))
  return store.get()!
}

it('runs one search at a time until it is stopped', async () => {
  const { store, request } = setup(endless)
  const listener = vi.fn()
  store.subscribe(listener)
  expect(store.start(request)).toBe(true)
  expect(store.start(request)).toBe(false)
  await vi.waitFor(() => expect(store.get()!.event).toBe(event))
  expect(listener).toHaveBeenCalled()
  store.dismiss()
  expect(store.get()!.running).toBe(true)
  store.stop()
  expect((await finished(store)).time.end).toBeDefined()
  store.dismiss()
  expect(store.get()).toBeUndefined()
})

it('keeps the error of a failed search', async () => {
  // biome-ignore lint/correctness/useYield: fails before the first event
  const { store, request } = setup(async function* () {
    throw new Error('broken')
  })
  store.start(request)
  expect((await finished(store)).error).toBe('broken')
})

it('stops the search of a removed team', async () => {
  const { database, teamId, store, request } = setup(endless)
  store.start(request)
  database.teams.remove(teamId)
  await finished(store)
})
