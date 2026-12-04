import { enumerateLocalTeams } from './teamLocalConstruction'

it('joins local choices with shared identities and local structural constraints', () => {
  const teams = [
    ...enumerateLocalTeams([
      {
        member: 'a',
        domains: [
          ['x', 'y'],
          ['p', 'q'],
        ],
        allowed: (ids) => ids[1] !== 'q',
      },
      {
        member: 'b',
        domains: [
          ['x', 'z'],
          ['p', 'r'],
        ],
        allowed: () => true,
      },
    ]),
  ]
  expect(teams).toEqual([
    { a: ['x', 'p'], b: ['z', 'r'] },
    { a: ['y', 'p'], b: ['x', 'r'] },
    { a: ['y', 'p'], b: ['z', 'r'] },
  ])
})

it('keeps locally lower-ranked alternatives that free a shared item', () => {
  const teams = [
    ...enumerateLocalTeams([
      { member: 'a', domains: [['shared', 'other']], allowed: () => true },
      { member: 'b', domains: [['shared']], allowed: () => true },
    ]),
  ]
  expect(teams).toEqual([{ a: ['other'], b: ['shared'] }])
})

it('prunes impossible partial local sets without losing feasible joins', () => {
  const teams = [
    ...enumerateLocalTeams([
      {
        member: 'a',
        domains: [
          ['a', 'b'],
          ['a2', 'b2'],
        ],
        possible: (ids, remaining) =>
          [...ids, ...remaining.flat()].some((id) => id.startsWith('b')),
        allowed: (ids) => ids.some((id) => id.startsWith('b')),
      },
      { member: 'b', domains: [['a', 'z']], allowed: () => true },
    ]),
  ]
  expect(teams).toEqual([
    { a: ['a', 'b2'], b: ['z'] },
    { a: ['b', 'a2'], b: ['a'] },
    { a: ['b', 'a2'], b: ['z'] },
    { a: ['b', 'b2'], b: ['a'] },
    { a: ['b', 'b2'], b: ['z'] },
  ])
})

it('rejects duplicate members and duplicate choices within a domain', () => {
  expect(() => [
    ...enumerateLocalTeams([
      { member: 'a', domains: [['x', 'x']], allowed: () => true },
    ]),
  ]).toThrow('Duplicate local candidate')
  expect(() => [
    ...enumerateLocalTeams([
      { member: 'a', domains: [['x']], allowed: () => true },
      { member: 'a', domains: [['y']], allowed: () => true },
    ]),
  ]).toThrow('Duplicate local member')
})

it('matches independent enumeration for overlapping domains', () => {
  const domains = [
    ['x', 'y'],
    ['p', 'q'],
    ['x', 'z'],
    ['p', 'r'],
  ]
  const expected: string[] = []
  for (const a of domains[0])
    for (const b of domains[1])
      for (const c of domains[2])
        for (const d of domains[3])
          if (new Set([a, b, c, d]).size === 4)
            expected.push([a, b, c, d].join(','))
  const result = [
    ...enumerateLocalTeams([
      { member: 'a', domains: domains.slice(0, 2), allowed: () => true },
      { member: 'b', domains: domains.slice(2), allowed: () => true },
    ]),
  ].map(({ a, b }) => [...a, ...b].join(','))
  expect(result.sort()).toEqual(expected.sort())
})
