import { constructTeamBeam } from './teamTargetBeam'

it('constructs distinct complete assignments and retains multiple prefixes', async () => {
  const variables = [
    { member: 'a', slot: 0, candidates: [{ id: 'x' }, { id: 'y' }] },
    { member: 'b', slot: 0, candidates: [{ id: 'x' }, { id: 'z' }] },
    { member: 'c', slot: 0, candidates: [{ id: 'p' }, { id: 'q' }] },
  ]
  const results = await constructTeamBeam({
    variables,
    width: 4,
    perParent: 2,
    possible: () => true,
    score: (prefix) => [prefix.filter(({ id }) => id === 'x').length],
  })
  expect(
    results.every((items) => new Set(items.map(({ id }) => id)).size === 3)
  ).toBe(true)
  expect(new Set(results.map((items) => items[0].id))).toEqual(
    new Set(['x', 'y'])
  )
  expect(results.every((items) => items.length === 3)).toBe(true)
})

it('obeys partial structural checks and reports empty beams', async () => {
  const variables = [
    { member: 'a', slot: 0, candidates: [{ id: 'x' }, { id: 'y' }] },
    { member: 'b', slot: 0, candidates: [{ id: 'x' }] },
  ]
  const build = (possible: (prefix: readonly { id: string }[]) => boolean) =>
    constructTeamBeam({
      variables,
      width: 5,
      perParent: 5,
      possible,
      score: () => [0],
    })
  expect(await build((prefix) => prefix[0].id !== 'x')).toEqual([
    [{ id: 'y' }, { id: 'x' }],
  ])
  expect(await build((prefix) => prefix[0].id !== 'y')).toEqual([])
})

it('rejects invalid scores and repeated variables', async () => {
  const variable = { member: 'a', slot: 0, candidates: [{ id: 'x' }] }
  const options = {
    width: 1,
    perParent: 1,
    possible: () => true,
    score: () => [0],
  }
  await expect(
    constructTeamBeam({ ...options, variables: [variable, variable] })
  ).rejects.toThrow('duplicate')
  await expect(
    constructTeamBeam({
      ...options,
      variables: [variable],
      score: () => [Number.NaN],
    })
  ).rejects.toThrow('finite')
})

it('allows other tasks to run between beam steps', async () => {
  let yielded = false
  setTimeout(() => {
    yielded = true
  }, 0)
  await constructTeamBeam({
    variables: [
      { member: 'a', slot: 0, candidates: [{ id: 'x' }] },
      { member: 'a', slot: 1, candidates: [{ id: 'y' }] },
    ],
    width: 1,
    perParent: 1,
    possible: () => true,
    score: () => [0],
    onStep: (step) => {
      if (step === 2) expect(yielded).toBe(true)
    },
  })
})
