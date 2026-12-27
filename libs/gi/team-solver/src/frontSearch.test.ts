import { createFrontSearch } from './frontSearch.js'
import { createTeamModel } from './model.js'
import { randomProblem } from './randomProblem.test-util.js'

describe('front search', () => {
  it.each([
    [2, 2, 25],
    [2, 3, 60],
    [3, 3, 8],
  ])(
    'proves the best team of %d members with %d artifacts per slot',
    async (memberCount, perSlot, cases) => {
      let branches = 0
      let found = 0
      let byState = 0
      for (let seed = 1; seed <= cases; seed++) {
        // the test runner needs to hear from this thread
        await new Promise((resolve) => setTimeout(resolve, 0))
        const random = randomProblem(seed * 7919, memberCount, perSlot)
        const { problem, teams, valuesOf, next } = random
        // a minimum that some teams reach
        let values = [...teams()]
        if (problem.targets.length > 1 && values.length) {
          const minimum = values[Math.floor(next() * values.length)][1]
          problem.minima = [minimum]
          values = values.filter(([, constraint]) => constraint >= minimum)
        }
        const model = createTeamModel(problem)
        let best: number | undefined
        for (const [objective] of values)
          if (best === undefined || objective > best) best = objective

        // from nothing, from a weaker team and from the best one
        const weaker = values[Math.floor(next() * values.length)]?.[0]
        const starts = [...new Set([undefined, weaker, best])]
        // by set bonuses whenever that is possible, and as small targets are
        const ways = [0, undefined]
        for (const [start, way] of starts.flatMap((start) =>
          ways.map((way) => [start, way] as const)
        )) {
          let record = start
          const search = createFrontSearch(model, way)!.search
          let inStates = false
          for (const limit of search({
            onStage: ({ stage }) => {
              if (stage === 'states') inStates = true
            },
            record: () => record,
            onTeam: (team) => {
              expect(new Set(team.flat()).size).toBe(5 * memberCount)
              team.forEach((ids, m) => {
                expect(model.setsAllowed(m, ids.map(model.set))).toBe(true)
              })
              const [objective, constraint] = valuesOf(team)
              if (model.minima.length && constraint < model.minima[0]) return
              if (record === undefined || objective > record) record = objective
            },
          })) {
            if (limit === undefined) continue
            branches++
            // the limit holds for every team
            if (best !== undefined)
              expect(limit).toBeGreaterThanOrEqual(best - 1e-9 * Math.abs(best))
          }
          if (inStates) byState++
          if (best === undefined) expect(record).toBeUndefined()
          else expect(record).toBeCloseTo(best, 6)
        }
        if (best !== undefined) found++
      }
      expect(found).toBeGreaterThan(cases / 3)
      // both ways to search are covered
      expect(byState).toBeGreaterThan(0)
      // the search really had to settle shared artifacts
      expect(branches).toBeGreaterThan(0)
    },
    300_000
  )

  it('sees at once that a minimum is out of reach', () => {
    for (let seed = 1, done = 0; done < 5; seed++) {
      const { problem, teams } = randomProblem(seed * 7919, 2, 3)
      const constraints = [...teams()].map(([, constraint]) => constraint)
      if (problem.targets.length < 2 || !constraints.length) continue
      done++
      const most = Math.max(...constraints)
      problem.minima = [most + 10 * Math.abs(most) + 1000]
      const onTeam = vi.fn()
      const log = vi.fn()
      const { search } = createFrontSearch(createTeamModel(problem))!
      for (const _ of search({ record: () => undefined, onTeam, log }));
      expect(onTeam).not.toHaveBeenCalled()
      // not even one front
      expect(log).not.toHaveBeenCalled()
    }
  })
})
