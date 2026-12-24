import type { OptNode } from '@genshin-optimizer/gi/wr'
import { dynRead, prod, sum } from '@genshin-optimizer/gi/wr'
import type { Team, TeamProblem } from './problem.js'
import { randomProblem } from './randomProblem.test-util.js'
import { createSearchHost, type SearchReply } from './searchHost.js'
import {
  type SearchPort,
  solveTeam,
  type TeamSearchEvent,
  type TeamSearchOptions,
} from './solveTeam.js'

/** A worker on this thread. `intercept` may change or drop its replies. */
function hostedWorker(
  intercept: (reply: SearchReply) => SearchReply | undefined = (reply) => reply,
  shareAfterMs?: number
): SearchPort {
  let ended = false
  const port: SearchPort = {
    postMessage: (command) => {
      const copy = structuredClone(command)
      setTimeout(() => !ended && void handle(copy), 0)
    },
    terminate: () => {
      ended = true
      stop()
    },
    onmessage: null,
    onerror: null,
  }
  const { handle, stop } = createSearchHost((reply) => {
    const data = intercept(structuredClone(reply))
    if (data && !ended) port.onmessage?.({ data } as MessageEvent<SearchReply>)
  }, shareAfterMs)
  return port
}

async function solve(
  problem: TeamProblem,
  options: Partial<TeamSearchOptions> & Pick<TeamSearchOptions, 'verify'>
) {
  const events: TeamSearchEvent[] = []
  for await (const event of solveTeam(problem, {
    createWorker: () => hostedWorker(),
    ...options,
  }))
    events.push(event)
  return { events, last: events.at(-1)! }
}

function setup(seed: number) {
  const { problem, teams, valuesOf } = randomProblem(seed, 2, 3)
  problem.minima = problem.targets.slice(1).map(() => -1e6)
  const verify = (team: Team) => {
    const [objective, ...constraints] = valuesOf(team)
    return { objective, constraints }
  }
  const values = [...teams()].map(([objective]) => objective)
  return { problem, verify, best: Math.max(...values), count: values.length }
}
/** A problem with some teams, for cases that need no particular one. */
const { problem, verify, best } = setup(7919)

/** Neither its value nor its logarithm is monotone in any stat. */
const incomparable = (): TeamProblem => {
  const read = (i: number) => dynRead(problem.inputs[i].key) as OptNode
  return {
    ...problem,
    // a set count that is not compared with a threshold
    targets: [
      sum(prod(read(0), read(1)), read(3)) as OptNode,
      ...problem.targets.slice(1),
    ],
  }
}

describe('solving a team', () => {
  it.each([1, 2])('proves the best team with %d threads', async (threads) => {
    let solved = 0
    for (let seed = 1; seed <= 12; seed++) {
      const { problem, verify, best, count } = setup(seed * 7919)
      const { events, last } = await solve(problem, { verify, threads })
      expect(last.status).toBe('proven')
      if (!count) {
        expect(last.best).toBeUndefined()
        continue
      }
      solved++
      expect(last.best!.value).toEqual(verify(last.best!.team))
      expect(last.best!.value.objective).toBeCloseTo(best, 6)
      // reported teams only get better, and no limit is below the best team
      let previous = Number.NEGATIVE_INFINITY
      for (const event of events) {
        const objective = event.best?.value.objective ?? previous
        expect(objective).toBeGreaterThanOrEqual(previous)
        previous = objective
        if (event.limit !== undefined)
          expect(event.limit).toBeGreaterThanOrEqual(best - 1e-6)
      }
    }
    expect(solved).toBeGreaterThan(6)
  })

  it('shares the work of the fronts among all threads', async () => {
    const parts = [0, 0, 0]
    for (let seed = 1; seed <= 6; seed++) {
      const { problem, verify, best, count } = setup(seed * 7919)
      let id = 0
      const { last } = await solve(problem, {
        verify,
        threads: 3,
        createWorker: () => {
          const own = id++
          return hostedWorker((reply) => {
            if (reply.reply === 'workDone') parts[own]++
            return reply
          }, 0)
        },
      })
      expect(last.status).toBe('proven')
      if (count) expect(last.best!.value.objective).toBeCloseTo(best, 6)
    }
    for (const count of parts) expect(count).toBeGreaterThan(10)
  })

  it('gives up when a part of the work is too much', async () => {
    let failed = 0
    const { last } = await solve(problem, {
      verify,
      threads: 3,
      createWorker: () =>
        hostedWorker(
          (reply) =>
            reply.reply === 'workDone' && !failed++
              ? { reply: 'workDone', id: reply.id }
              : reply,
          0
        ),
    })
    expect(last.status).toBe('unproven')
    expect(last.best).toBeDefined()
  })

  it('proves that no team reaches a minimum', async () => {
    const hopeless = {
      ...problem,
      targets: [problem.targets[0], problem.targets[0]],
      minima: [1e9],
    }
    const { last } = await solve(hopeless, {
      verify: (team) => {
        const { objective } = verify(team)
        return { objective, constraints: [objective] }
      },
    })
    expect(last).toEqual({ status: 'proven' })
  })

  it('proves that an empty slot leaves no team', async () => {
    const [first, ...others] = problem.members
    const slots = [...first.slots.slice(1), []]
    const { events } = await solve(
      { ...problem, members: [{ ...first, slots }, ...others] },
      { verify }
    )
    expect(events).toEqual([{ status: 'proven' }])
  })

  it('has the best team of the starts when the fronts give up', async () => {
    const unsupported = incomparable()
    const { inputs } = unsupported
    const value = (team: Team) => {
      const sums = inputs.map((_, i) =>
        team.reduce(
          (total, ids, m) =>
            total +
            ids.reduce((sum, id, slot) => {
              const artifact = unsupported.members[m].slots[slot].find(
                (artifact) => artifact.id === id
              )!
              return (
                sum + (artifact.values.find(([input]) => input === i)?.[1] ?? 0)
              )
            }, 0),
          0
        )
      )
      return {
        objective: sums[0] * sums[1] + sums[3],
        constraints: verify(team).constraints,
      }
    }
    const { last } = await solve(unsupported, { verify: value })
    expect(last.status).toBe('unproven')
    expect(last.best).toBeDefined()
  })

  it('ends when the starts find nothing better for a while', async () => {
    const { last } = await solve(incomparable(), {
      verify,
      quietMs: 50,
      createWorker: () =>
        hostedWorker((reply) =>
          reply.reply === 'prepared' || reply.reply === 'frontsDone'
            ? reply
            : undefined
        ),
    })
    expect(last).toEqual({ status: 'unproven' })
  })

  it('goes on from a team, unless it is no longer allowed', async () => {
    const { last } = await solve(problem, { verify })
    const start = last.best!.team
    const again = await solve(problem, { verify, start })
    expect(again.events[0].best).toEqual(last.best)
    expect(again.last).toEqual(last)
    const without = await solve(problem, {
      verify: (team) =>
        JSON.stringify(team) === JSON.stringify(start) && !seen++
          ? undefined
          : verify(team),
      start,
    })
    expect(without.events[0].best).toBeUndefined()
    expect(without.last.best!.value.objective).toBeCloseTo(best, 6)
  })
  let seen = 0

  it('keeps the best team when stopped', async () => {
    const controller = new AbortController()
    const events: TeamSearchEvent[] = []
    for await (const event of solveTeam(problem, {
      verify,
      signal: controller.signal,
      // the proof never arrives
      createWorker: () =>
        hostedWorker((reply) =>
          reply.reply === 'frontsDone' ? undefined : reply
        ),
    })) {
      events.push(event)
      if (event.best) controller.abort()
    }
    expect(events.at(-1)!.status).toBe('stopped')
    expect(events.at(-1)!.best).toBeDefined()
  })

  it('does nothing when stopped before it starts', async () => {
    const { events } = await solve(problem, {
      verify,
      signal: AbortSignal.abort(),
      createWorker: () => {
        throw new Error('No worker is needed')
      },
    })
    expect(events).toEqual([{ status: 'stopped' }])
  })

  it('fails when the calculator disagrees with the targets', async () => {
    await expect(
      solve(problem, {
        verify: (team) => {
          const { objective, constraints } = verify(team)
          return { objective: objective + 1, constraints }
        },
      })
    ).rejects.toThrow('disagrees')
  })

  it('reports a failed worker and ends the others', async () => {
    const ended: number[] = []
    let id = 0
    await expect(
      solve(problem, {
        verify,
        createWorker: () => {
          const own = id++
          const port = hostedWorker(() =>
            own ? { reply: 'error', message: 'Broken' } : undefined
          )
          const { terminate } = port
          port.terminate = () => {
            ended.push(own)
            terminate()
          }
          return own
            ? port
            : hostedWorkerThatAnswersOnlyToPrepare(port, () => ended.push(own))
        },
      })
    ).rejects.toThrow('Broken')
    expect(ended).toContain(1)
  })
})

function hostedWorkerThatAnswersOnlyToPrepare(
  port: SearchPort,
  onEnd: () => void
): SearchPort {
  return {
    ...port,
    postMessage({ command }) {
      if (command === 'prepare')
        setTimeout(
          () =>
            this.onmessage?.({
              data: { reply: 'prepared' },
            } as MessageEvent<SearchReply>),
          0
        )
    },
    terminate: onEnd,
  }
}
