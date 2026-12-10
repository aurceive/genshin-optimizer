import {
  countDistinctAssignments,
  countStructuralRegionPoints,
} from './teamStructuralCount'

it('counts injective assignments for all small domain combinations', () => {
  const choices = [[], ['x'], ['y'], ['x', 'y'], ['x', 'z']]
  for (const a of choices)
    for (const b of choices)
      for (const c of choices) {
        let expected = 0
        for (const x of a)
          for (const y of b)
            for (const z of c) if (new Set([x, y, z]).size === 3) expected++
        expect(countDistinctAssignments([a, b, c])).toBe(BigInt(expected))
      }
  expect(countDistinctAssignments([])).toBe(BigInt(1))
  expect(() => countDistinctAssignments([['x', 'x']])).toThrow('Duplicate')
})

it('multiplies independent slots and sums only disjoint regions', () => {
  const variables = [
    { member: 'a', slot: 0, candidates: ['x', 'y'] },
    { member: 'b', slot: 0, candidates: ['x', 'y'] },
    { member: 'a', slot: 1, candidates: ['p', 'q'] },
    { member: 'b', slot: 1, candidates: ['p', 'r'] },
  ]
  const regions: [number, number][][] = [
    [
      [0, 1],
      [0, 2],
      [0, 2],
      [0, 2],
    ],
    [
      [1, 2],
      [0, 2],
      [0, 2],
      [0, 2],
    ],
  ]
  expect(countStructuralRegionPoints(variables, regions)).toBe(BigInt(6))
  expect(() =>
    countStructuralRegionPoints(variables, [regions[0], regions[0]])
  ).toThrow('Overlapping')
  expect(() =>
    countStructuralRegionPoints(
      [{ ...variables[0], candidates: ['p'] }, ...variables.slice(1)],
      []
    )
  ).toThrow('different slots')
})
