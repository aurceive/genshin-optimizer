import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { prepareConstructiveTeamSearch } from './teamConstructiveSearch'

const REFERENCE = 8267474.407699972

describe.skipIf(!process.env['GO_TEAM_BASELINE_EXPORT'])(
  'private bound diagnostics',
  () => {
    it('reports how tight the region bound is around the reference team', async () => {
      const input = readFileSync(process.env['GO_TEAM_BASELINE_EXPORT']!)
      expect(createHash('sha256').update(input).digest('hex')).toBe(
        '6e6cc92315c3b2b7e58b75fe7d21aae27febc594ae8ba779d9d426472be48e15'
      )
      const db = new ArtCharDatabase(1, new SandboxStorage({}))
      db.importGOOD(JSON.parse(input.toString('utf8')), false, false, true)
      const team = db.teams.get('team_77')!
      const member = (key: string) =>
        team.loadoutData.find(
          (entry) => entry && db.teamChars.get(entry.teamCharId)?.key === key
        )!.teamCharId
      const prepared = await prepareConstructiveTeamSearch(
        db,
        'team_77',
        { teamCharId: member('Mitya'), customTarget: 'DMG*ERM' },
        [
          {
            target: { teamCharId: member('Valeriy'), customTarget: 'Fav prob' },
            minimum: 0.9397,
          },
        ]
      )
      const { variables, initialFrontier } = prepared.options
      const bound = prepared.bound!
      const reference = variables.map(
        (variable) => prepared.evaluator.initial[variable.member][variable.slot]
      )
      // the reference team survives dominance and the set partition
      const region = initialFrontier!.find((candidate) =>
        candidate.every(([start, end], i) =>
          variables[i].candidates.slice(start, end).includes(reference[i])
        )
      )
      expect(region).toBeDefined()
      const domains = region!.map(([start, end], i) =>
        variables[i].candidates.slice(start, end)
      )
      const names = Object.fromEntries(
        prepared.evaluator.members.map((m) => [m.teamCharId, m.characterKey])
      )
      const fixed = (keys: string[]) =>
        domains.map((domain, i) =>
          keys.includes(names[variables[i].member]) ? [reference[i]] : domain
        )
      const upper = (ds: string[][]) => {
        const open = ds.findIndex((domain) => domain.length > 1)
        return Math.max(...bound.upperBounds(ds, Math.max(0, open)).values())
      }
      const report = {
        none: upper(domains),
        Mitya: upper(fixed(['Mitya'])),
        others: upper(fixed(['Valeriy', 'Sucrose', 'Odette'])),
        MityaValeriy: upper(fixed(['Mitya', 'Valeriy'])),
        all: upper(fixed(['Mitya', 'Valeriy', 'Sucrose', 'Odette'])),
      }
      console.log('bound around the reference:', JSON.stringify(report))
      // at a single point the interval bound is the value itself
      expect(Math.abs(report.all - REFERENCE)).toBeLessThan(1e-6 * REFERENCE)
      // the bound never cuts the reference and tightens as members are fixed
      for (const value of Object.values(report))
        expect(value).toBeGreaterThanOrEqual(REFERENCE * (1 - 1e-9))
      expect(report.Mitya).toBeLessThanOrEqual(report.none)
      expect(report.MityaValeriy).toBeLessThanOrEqual(report.Mitya)
      const survivors = bound.propagate(
        fixed(['Valeriy', 'Sucrose', 'Odette']),
        REFERENCE
      )
      console.log(
        'Mitya candidates kept by the bound with the others fixed:',
        survivors?.slice(0, 5).map((domain) => domain.length)
      )
    }, 600000)
  }
)
