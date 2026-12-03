import { createSearchSpace, restoreSearchSpace } from './teamSearchSpace'

describe('team search space', () => {
  const variables = [
    { member: 'a', slot: 0, candidates: ['x', 'y'] },
    { member: 'b', slot: 0, candidates: ['x', 'z', 'w'] },
  ]

  it('round-trips model-scoped addresses without materializing the space', () => {
    const space = createSearchSpace(variables, 'settings')
    expect(space.total).toBe(BigInt(6))
    for (let i = BigInt(0); i < space.total; i += BigInt(1)) {
      const address = { model: space.identity, index: i.toString() }
      const point = space.pointAt(address)
      expect(space.addressOf(point)).toEqual(address)
    }
    expect(space.pointAt({ model: space.identity, index: '4' })).toEqual([1, 1])
    expect(space.assignmentAt({ model: space.identity, index: '4' })).toEqual({
      a: ['y'],
      b: ['z'],
    })
    expect(space.addressOfAssignment({ a: ['x'], b: ['x'] }).index).toBe('0')
    const restored = restoreSearchSpace(space.identity)
    expect(restored.pointAt({ model: space.identity, index: '4' })).toEqual([
      1, 1,
    ])
    expect(() => restoreSearchSpace('{"variables":"bad"}')).toThrow()
  })

  it('keeps its domain identity and mapping stable if caller mutates inputs', () => {
    const candidates = ['x', 'y']
    const groups = ['first', 'second']
    const variables = [
      { member: 'a', slot: 0, candidates, priority: 1, groups },
    ]
    const space = createSearchSpace(variables)
    expect(space.identity).toBe(JSON.stringify({ variables }))
    candidates.reverse()
    groups.reverse()
    expect(space.assignmentAt({ model: space.identity, index: '0' })).toEqual({
      a: ['x'],
    })
    expect(restoreSearchSpace(space.identity).identity).toBe(space.identity)
  })

  it('handles member keys safely and rejects slots that arrays cannot represent', () => {
    const space = createSearchSpace([
      { member: '__proto__', slot: 0, candidates: ['x'] },
    ])
    const address = { model: space.identity, index: '0' }
    expect(space.addressOfAssignment(space.assignmentAt(address))).toEqual(
      address
    )
    expect(() =>
      createSearchSpace([{ member: 'a', slot: 0xffffffff, candidates: ['x'] }])
    ).toThrow()
    expect(() =>
      createSearchSpace([
        {
          member: 'a',
          slot: 0,
          candidates: ['x'],
          priority: Number.POSITIVE_INFINITY,
        },
      ])
    ).toThrow()
  })

  it('validates model identity, point addresses and rectangular regions', () => {
    const space = createSearchSpace(variables, 'settings')
    expect(() => space.pointAt({ model: 'other', index: '0' })).toThrow(
      'Search domains changed'
    )
    for (const index of ['-1', '01', '6', '1.0', '']) {
      expect(() => space.pointAt({ model: space.identity, index })).toThrow()
    }
    expect(() => space.addressOf([2, 0])).toThrow()
    expect(() =>
      space.addressOfAssignment({ a: ['x'], b: ['missing'] })
    ).toThrow()
    const sparse = ['x']
    sparse.length = 5
    expect(() => space.addressOfAssignment({ a: sparse, b: ['x'] })).toThrow()
    expect(
      space.regionSize([
        [0, 2],
        [1, 3],
      ])
    ).toBe(BigInt(4))
    expect(
      space.regionSize([
        [0, 0],
        [1, 3],
      ])
    ).toBe(BigInt(0))
    expect(() =>
      space.regionSize([
        [0, 3],
        [0, 3],
      ])
    ).toThrow()
    expect(() => space.regionSize([[0, 2]])).toThrow()
    expect(() => space.regionSize(Array(2))).toThrow()
    expect(
      space.regionsOverlap(
        [
          [0, 1],
          [0, 3],
        ],
        [
          [1, 2],
          [0, 3],
        ]
      )
    ).toBe(false)
    expect(
      space.regionsOverlap(
        [
          [0, 2],
          [0, 2],
        ],
        [
          [1, 2],
          [1, 3],
        ]
      )
    ).toBe(true)
    expect(
      space.regionsOverlap(
        [
          [0, 0],
          [0, 3],
        ],
        [
          [0, 2],
          [0, 3],
        ]
      )
    ).toBe(false)
  })

  it('handles large and empty Cartesian models exactly', () => {
    const variables = Array.from({ length: 20 }, (_, slot) => ({
      member: 'a',
      slot,
      candidates: Array.from({ length: 100 }, (_, i) => `${slot}-${i}`),
    }))
    const space = createSearchSpace(variables)
    expect(space.total).toBe(BigInt(`1${'0'.repeat(40)}`))
    const last = {
      model: space.identity,
      index: (space.total - BigInt(1)).toString(),
    }
    expect(space.addressOf(space.pointAt(last))).toEqual(last)
    const empty = createSearchSpace([{ member: 'a', slot: 0, candidates: [] }])
    expect(empty.total).toBe(BigInt(0))
    expect(() => empty.pointAt({ model: empty.identity, index: '0' })).toThrow()
  })

  it('maps all points of disjoint rectangles without gaps or duplicate addresses', () => {
    const space = createSearchSpace(variables)
    const regions = [
      [
        [0, 1],
        [0, 3],
      ],
      [
        [1, 2],
        [0, 2],
      ],
      [
        [1, 2],
        [2, 3],
      ],
    ] as const
    const addresses = new Set<string>()
    for (const [i, region] of regions.entries()) {
      for (const other of regions.slice(i + 1))
        expect(space.regionsOverlap(region, other)).toBe(false)
      for (let a = region[0][0]; a < region[0][1]; a++)
        for (let b = region[1][0]; b < region[1][1]; b++) {
          const address = space.addressOf([a, b])
          expect(addresses.has(address.index)).toBe(false)
          addresses.add(address.index)
          expect(
            space.addressOfAssignment(space.assignmentAt(address))
          ).toEqual(address)
        }
    }
    expect(BigInt(addresses.size)).toBe(space.total)
    expect(
      regions.reduce((n, region) => n + space.regionSize(region), BigInt(0))
    ).toBe(space.total)
  })
})
