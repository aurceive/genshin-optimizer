import {
  candidateComponents,
  matchingSupportedDomains,
} from './teamConstraintPropagation'

describe('all-different domain propagation', () => {
  it('finds independent components using shared item identities, not slot names', () => {
    expect(
      candidateComponents([['a', 'b'], ['c'], ['b', 'd'], ['e'], ['d', 'f']])
    ).toEqual([[0, 2, 4], [1], [3]])
    expect(candidateComponents([[], ['a']])).toEqual([[0], [1]])
  })

  it('removes choices that cannot belong to a matching', () => {
    expect(
      matchingSupportedDomains([
        ['a', 'b'],
        ['a', 'b'],
        ['a', 'b', 'c'],
      ])
    ).toEqual([['a', 'b'], ['a', 'b'], ['c']])
    expect(matchingSupportedDomains([['a'], ['a']])).toBeUndefined()
  })

  it('finds exactly the supported choices for every small domain combination', () => {
    const choices = [
      ['a'],
      ['b'],
      ['c'],
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
      ['a', 'b', 'c'],
    ]
    for (const a of choices)
      for (const b of choices)
        for (const c of choices) {
          const domains = [a, b, c]
          const assignments = a.flatMap((x) =>
            b.flatMap((y) =>
              c
                .filter((z) => new Set([x, y, z]).size === 3)
                .map((z) => [x, y, z])
            )
          )
          const result = matchingSupportedDomains(domains)
          if (!assignments.length) expect(result).toBeUndefined()
          else
            expect(result).toEqual(
              domains.map((domain, i) =>
                domain.filter((id) =>
                  assignments.some((assignment) => assignment[i] === id)
                )
              )
            )
        }
  })

  it('retains choices supported by an unassigned item', () => {
    expect(
      matchingSupportedDomains([
        ['a', 'b'],
        ['b', 'c'],
      ])
    ).toEqual([
      ['a', 'b'],
      ['b', 'c'],
    ])
  })

  it('matches exhaustive four-variable assignments with extra items', () => {
    const choices = [
      ['a'],
      ['a', 'b'],
      ['a', 'b', 'c'],
      ['b', 'c', 'd'],
      ['a', 'c', 'd', 'e'],
      ['a', 'b', 'c', 'd', 'e'],
    ]
    for (const a of choices)
      for (const b of choices)
        for (const c of choices)
          for (const d of choices) {
            const domains = [a, b, c, d]
            const assignments = a.flatMap((w) =>
              b.flatMap((x) =>
                c.flatMap((y) =>
                  d
                    .filter((z) => new Set([w, x, y, z]).size === 4)
                    .map((z) => [w, x, y, z])
                )
              )
            )
            const result = matchingSupportedDomains(domains)
            if (!assignments.length) expect(result).toBeUndefined()
            else
              expect(result).toEqual(
                domains.map((domain, i) =>
                  domain.filter((id) =>
                    assignments.some((assignment) => assignment[i] === id)
                  )
                )
              )
          }
  })

  it('preserves every supported choice with separate and bridged components', () => {
    const choices = [
      [],
      ['a'],
      ['b'],
      ['x'],
      ['y'],
      ['a', 'b'],
      ['x', 'y'],
      ['b', 'x'],
    ]
    for (const a of choices)
      for (const b of choices)
        for (const c of choices)
          for (const d of choices) {
            const domains = [a, b, c, d]
            const assignments = a.flatMap((w) =>
              b.flatMap((x) =>
                c.flatMap((y) =>
                  d
                    .filter((z) => new Set([w, x, y, z]).size === 4)
                    .map((z) => [w, x, y, z])
                )
              )
            )
            const result = matchingSupportedDomains(domains)
            if (!assignments.length) expect(result).toBeUndefined()
            else
              expect(result).toEqual(
                domains.map((domain, i) =>
                  domain.filter((id) =>
                    assignments.some((assignment) => assignment[i] === id)
                  )
                )
              )
          }
  })
})
