import { memberEnvelope } from './teamMemberEnvelope'

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

describe('member envelope', () => {
  it('matches brute force over builds that obey sets and the constraint', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = random(seed)
      // inputs: 0 atk, 1 cr, 2 count of set A
      const slots = Array.from({ length: 5 }, (_, s) =>
        Array.from({ length: 4 }, (_, k) => `s${s}i${k}`)
      )
      const data = new Map(
        slots.flat().map((id) => {
          const set = next() < 0.5 ? 'A' : 'B'
          return [
            id,
            {
              set,
              vector: Float64Array.of(
                Math.round(next() * 10),
                Math.round(next() * 10) / 10,
                set === 'A' ? 1 : 0
              ),
            },
          ]
        })
      )
      // set rule: at least three pieces of A; constraint: cr >= 1.5
      const setsPossible = (sets: readonly ReadonlySet<string>[]) =>
        sets.filter((options) => options.has('A')).length >= 3
      const minimum = 1.5
      const results = memberEnvelope({
        slots,
        vector: (_, id) => data.get(id)!.vector,
        set: (id) => data.get(id)!.set,
        supportedSets: (sets) => {
          if (!setsPossible(sets)) return undefined
          return sets.map(
            (options, s) =>
              new Set(
                [...options].filter((key) =>
                  setsPossible(
                    sets.map((other, t) => (t === s ? new Set([key]) : other))
                  )
                )
              )
          )
        },
        constraintsPossible: (_, hi) => hi[1] >= minimum,
        extremes: [
          { input: 0, sign: 1 },
          { input: 0, sign: -1 },
          { input: 1, sign: 1 },
        ],
        inputCount: 3,
      })
      let maxAtk = Number.NEGATIVE_INFINITY
      let minAtk = Number.POSITIVE_INFINITY
      let maxCr = Number.NEGATIVE_INFINITY
      const visit = (s: number, picked: string[]) => {
        if (s === 5) {
          const total = new Float64Array(3)
          for (const id of picked)
            data.get(id)!.vector.forEach((x, k) => {
              total[k] += x
            })
          if (total[2] < 3 || total[1] < minimum) return
          maxAtk = Math.max(maxAtk, total[0])
          minAtk = Math.min(minAtk, total[0])
          maxCr = Math.max(maxCr, total[1])
          return
        }
        for (const id of slots[s]) visit(s + 1, [...picked, id])
      }
      visit(0, [])
      expect(results.map(({ value }) => value)).toEqual([maxAtk, minAtk, maxCr])
    }
  })
})
