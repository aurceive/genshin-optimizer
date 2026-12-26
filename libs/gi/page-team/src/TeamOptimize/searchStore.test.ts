import { createFinishAlert } from './finishAlert'
import { teamFixture } from './fixture.test-util'
import {
  addMoment,
  createTeamSearchStore,
  type SearchMoment,
  type TeamSearchRunner,
} from './searchStore'

const progress = { status: 'running' } as const

/** A search that reports once and then waits to be stopped. */
const endless: TeamSearchRunner = async function* ({ signal }) {
  yield progress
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
    config: { objective: { expression: '1' }, constraints: [] },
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
  await vi.waitFor(() => expect(store.get()!.progress).toBe(progress))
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
  expect((await finished(store)).error?.message).toBe('broken')
})

it('stops the search of a removed team', async () => {
  const { database, teamId, store, request } = setup(endless)
  store.start(request)
  database.teams.remove(teamId)
  await finished(store)
})

it('saves the best team as soon as there is one', async () => {
  const assignment = { a: ['1', '2', '3', '4', '5'] }
  const best = { assignment, value: { objective: 5, constraints: [] } }
  const better = { assignment, value: { objective: 6, constraints: [] } }
  let proceed = () => {}
  const { database, store, request } = setup(async function* () {
    yield { status: 'running' }
    yield { status: 'running', best, limit: 9 }
    await new Promise<void>((resolve) => {
      proceed = resolve
    })
    yield { status: 'proven', best: better }
  })
  const results = () => database.teamOptResults.values
  store.start(request)
  await vi.waitFor(() =>
    expect(results()).toMatchObject([{ status: 'stopped', best, limit: 9 }])
  )
  proceed()
  await finished(store)
  expect(results()).toMatchObject([{ status: 'proven', best: better }])
  expect(results()[0].limit).toBeUndefined()

  // another search adds its own result
  store.start(request)
  await vi.waitFor(() => expect(results()).toHaveLength(2))
  proceed()
  await finished(store)
})

it('saves nothing without a team, unless there is none', async () => {
  const { database, store, request } = setup(async function* () {
    yield { status: 'stopped' }
  })
  store.start(request)
  await finished(store)
  expect(database.teamOptResults.keys).toEqual([])
  const none = setup(async function* () {
    yield { status: 'proven' }
  })
  none.store.start(none.request)
  await finished(none.store)
  expect(none.database.teamOptResults.values).toMatchObject([
    { status: 'proven' },
  ])
})

it('tells when a search ends, but not when it was stopped', async () => {
  const { store, request } = setup(async function* ({ threads }) {
    yield { status: threads === 1 ? 'proven' : 'stopped' }
  })
  const alert = vi.fn()
  const finishAlert = createFinishAlert(store, alert)
  store.start(request)
  await finished(store)
  expect(alert).not.toHaveBeenCalled()
  finishAlert.set('done')
  store.start({ ...request, threads: 2 })
  await finished(store)
  expect(alert).not.toHaveBeenCalled()
  store.start(request)
  await finished(store)
  expect(alert.mock.calls).toEqual([['done']])
})

it('saves the chart as it grows, and is silent when it is stopped', async () => {
  const assignment = { a: ['1', '2', '3', '4', '5'] }
  const value = { objective: 5, constraints: [] }
  const best = { assignment, value }
  const curve = {
    points: [{ assignment, value, stat: 1, proven: true }],
    done: 0,
    total: 16,
    maximumProven: true,
  }
  const { database, store, request } = setup(async function* ({ signal }) {
    yield { status: 'proven', best }
    yield { status: 'proven', best, curve }
    await new Promise((resolve) =>
      signal.addEventListener('abort', resolve, { once: true })
    )
  })
  const alert = vi.fn()
  createFinishAlert(store, alert).set('done')
  store.start(request)
  await vi.waitFor(() =>
    expect(database.teamOptResults.values).toMatchObject([
      { status: 'proven', best, curve },
    ])
  )
  store.stop()
  await finished(store)
  expect(alert).not.toHaveBeenCalled()
})

it('knows when the database is no longer the one that is searched', async () => {
  const { database, teamId, store, request } = setup(endless)
  store.start(request)
  await vi.waitFor(() => expect(store.get()!.progress).toBe(progress))
  // saving anything touches the meta data
  database.dbMeta.set({ name: 'x' })
  expect(store.get()!.changed).toBe(false)
  database.teams.set(teamId, { name: 'another' })
  expect(store.get()!.changed).toBe(true)
  store.stop()
  await finished(store)
  store.start(request)
  expect(store.get()!.changed).toBe(false)
  store.stop()
  await finished(store)
  // a finished search is still shown
  database.teams.set(teamId, { name: 'a third' })
  expect(store.get()!.changed).toBe(true)
})

it('keeps every better team and only some changes of the limit', () => {
  let history: readonly SearchMoment[] = []
  const add = (moment: SearchMoment) => {
    history = addMoment(history, moment)
  }
  add({ time: 0 })
  expect(history).toEqual([])
  add({ time: 1, best: 5 })
  add({ time: 2, best: 5 })
  add({ time: 3, best: 5, limit: 100 })
  add({ time: 4, best: 5, limit: 99.999 })
  expect(history.map(({ time }) => time)).toEqual([1, 3])
  for (let i = 0; i < 2000; i++)
    add({ time: 5 + i, best: 6 + Math.floor(i / 500), limit: 90 - i / 50 })
  expect(history.length).toBeLessThanOrEqual(400)
  expect(new Set(history.map(({ best }) => best))).toEqual(
    new Set([5, 6, 7, 8, 9])
  )
  expect(history.at(-1)!.time).toBe(2004)
})
