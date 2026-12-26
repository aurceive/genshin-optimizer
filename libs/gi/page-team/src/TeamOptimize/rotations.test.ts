import type { TeamRotation } from '@genshin-optimizer/gi/db'
import { teamFixture } from './fixture.test-util'
import { addRotation, removeRotation, rotationHits } from './rotations'

const rotation = (weight: number, time?: number): TeamRotation => ({
  name: 'main',
  ...(time && { time }),
  buffs: [],
  moments: [
    {
      buffs: [],
      hits: [1, 2].map((times) => ({
        character: 'Mitya',
        target: {
          weight: weight * times,
          path: ['burst', 'skillDmg'],
          hitMode: 'avgHit',
          bonusStats: {},
          description: '',
        },
      })),
    },
  ],
})

it('adds a rotation with its target, and replaces it without another', () => {
  const { database, teamId } = teamFixture()
  const team = () => database.teams.get(teamId)!
  database.teams.set(teamId, {
    teamTargets: [{ name: 'main', expression: '' }],
  })
  addRotation(database, teamId, rotation(1, 19.7))
  const targets = [
    { name: 'main', expression: '' },
    { name: 'main 2', expression: '[Team: main] / 19.7' },
  ]
  expect(team().teamTargets).toEqual(targets)
  addRotation(database, teamId, rotation(2))
  expect(team().teamRotations!.map(rotationHits)).toEqual([6])
  expect(team().teamTargets).toEqual(targets)
  removeRotation(database, teamId, 'main')
  expect(team().teamRotations).toBeUndefined()
  addRotation(database, teamId, { ...rotation(1), name: 'other' })
  expect(team().teamTargets!.at(-1)).toEqual({
    name: 'other',
    expression: '[Team: other]',
  })
})
