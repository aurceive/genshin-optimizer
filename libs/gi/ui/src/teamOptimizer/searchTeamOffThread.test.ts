import type { ArtCharDatabase, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { evaluateCurrentTeamTarget } from './currentTarget'
import { hostedTeamWorker, teamFixture } from './fixture.test-util'
import { TeamTargetValueError } from './problem'
import type { TeamSearchProgress } from './searchTeam'
import { searchTeamOffThread, type TeamSearchPort } from './searchTeamOffThread'

async function search(
  database: ArtCharDatabase,
  teamId: string,
  config: { objective: TeamTargetSpec; plot?: TeamTargetSpec },
  options: Parameters<typeof searchTeamOffThread>[3] = {}
) {
  const events: TeamSearchProgress[] = []
  for await (const event of searchTeamOffThread(
    database,
    teamId,
    { ...config, constraints: [] },
    { threads: 1, createWorker: () => hostedTeamWorker(), ...options }
  ))
    events.push(event)
  return events
}

it('reports the best team, the chart and the team as it is', async () => {
  const { db, teamId, target, ids } = teamFixture()
  const plot = { teamCharId: ids[1], customTarget: 'dmg' }
  const terminate = vi.fn()
  const events = await search(
    db,
    teamId,
    { objective: target, plot },
    { createWorker: () => hostedTeamWorker(terminate) }
  )
  const { status, best, curve, current } = events.at(-1)!
  expect(status).toBe('proven')
  expect(curve!.points.length).toBeGreaterThan(0)
  const value = (spec: TeamTargetSpec, assignment?: Record<string, string[]>) =>
    evaluateCurrentTeamTarget(db, teamId, spec, assignment)
  expect(best!.value.objective).toBeCloseTo(value(target, best!.assignment), 6)
  expect(best!.stat).toBeCloseTo(value(plot, best!.assignment), 6)
  expect(current!.objective).toBeCloseTo(value(target), 6)
  expect(current!.stat).toBeCloseTo(value(plot), 6)
  // the same object while the team is the same: the page compares it
  const bests = events.flatMap(({ best }) => best ?? [])
  expect(new Set(bests).size).toBe(
    new Set(bests.map((best) => JSON.stringify(best))).size
  )
  expect(terminate).toHaveBeenCalledOnce()
})

it('stops', async () => {
  const { db, teamId, target } = teamFixture()
  const events = await search(
    db,
    teamId,
    { objective: target },
    { signal: AbortSignal.abort() }
  )
  expect(events.map(({ status }) => status)).toEqual(['stopped'])
})

it('fails like a search in this thread', async () => {
  const { db, teamId } = teamFixture()
  const objective = { expression: '1 / 0' }
  const error = await search(db, teamId, { objective }).catch((e) => e)
  expect(error).toBeInstanceOf(TeamTargetValueError)
  expect(error.target).toEqual(objective)
  await expect(
    search(db, 'missing', { objective: { expression: '1' } })
  ).rejects.toThrow('four-member team')
  const silent: TeamSearchPort = {
    ...hostedTeamWorker(),
    postMessage: () => silent.onerror?.({ message: 'no worker' } as never),
  }
  await expect(
    search(db, teamId, { objective }, { createWorker: () => silent })
  ).rejects.toThrow('no worker')
})
