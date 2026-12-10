import type { OptNode } from '@genshin-optimizer/gi/wr'
import {
  constant,
  dynRead,
  min,
  prod,
  sum,
  threshold,
} from '@genshin-optimizer/gi/wr'
import { dominanceKept, inputDirections } from './teamDominance'

function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
}

describe('k-dominance under a shared inventory', () => {
  const members = ['m', 'v', 's']
  const stats = ['atk', 'cr', 'hp']
  const keys = members.flatMap((m) => stats.map((s) => `${m}.${s}`))
  const index = new Map(keys.map((key, i) => [key, i]))
  const read = (key: string) => dynRead(key) as OptNode
  // hp only matters through a threshold, cr of m is capped; v.hp is unused
  const objective = prod(
    sum(read('m.atk'), read('s.atk'), 10),
    sum(1, min(read('m.cr'), 0.7)),
    threshold(read('m.hp'), 60, 1.3, 1),
    sum(read('v.atk'), 5)
  ) as OptNode
  const constraint = sum(read('v.cr'), constant(0.05)) as OptNode
  const minimum = 0.5

  function value(node: OptNode, input: Float64Array): number {
    const ops = (node.operands as OptNode[]).map((n) => value(n, input))
    switch (node.operation) {
      case 'const':
        return node.value
      case 'read':
        return input[index.get(node.path[1])!]
      case 'add':
        return ops.reduce((a, b) => a + b, 0)
      case 'mul':
        return ops.reduce((a, b) => a * b, 1)
      case 'min':
        return Math.min(...ops)
      case 'threshold':
        return ops[0] >= ops[1] ? ops[2] : ops[3]
      default:
        throw new Error('unsupported')
    }
  }

  it('keeps the brute-force optimum while removing dominated items', () => {
    let removedTotal = 0
    for (let seed = 1; seed <= 12; seed++) {
      const next = random(seed)
      // two slots, shared items, two sets per slot
      const items = Array.from({ length: 2 }, (_, slot) =>
        Array.from({ length: 7 }, (_, k) => ({
          id: `s${slot}i${k}`,
          set: next() < 0.5 ? 'A' : 'B',
          atk: Math.round(next() * 6) * 5,
          cr: Math.round(next() * 5) / 10,
          hp: Math.round(next() * 4) * 20,
        }))
      )
      const byId = new Map(items.flat().map((item) => [item.id, item]))
      const vector = (member: string, id: string) => {
        const v = new Float64Array(keys.length)
        const item = byId.get(id)!
        for (const stat of stats)
          v[index.get(`${member}.${stat}`)!] = item[stat as 'atk' | 'cr' | 'hp']
        return v
      }
      // member s needs both items of one set (a set rule outside the formula)
      const setsOk = (member: string, ids: string[]) =>
        member !== 's' || byId.get(ids[0])!.set === byId.get(ids[1])!.set
      const lo = new Float64Array(keys.length)
      const hi = new Float64Array(keys.length)
      for (const member of members)
        for (const slotItems of items)
          for (const stat of stats) {
            const values = slotItems.map((item) => item[stat as 'atk'])
            lo[index.get(`${member}.${stat}`)!] += Math.min(...values)
            hi[index.get(`${member}.${stat}`)!] += Math.max(...values)
          }
      const directions = inputDirections([objective, constraint], keys, lo, hi)
      expect(directions[index.get('v.hp')!]).toBe(0)
      const domains = members.map((member) =>
        items.map((slotItems) => {
          const kept = dominanceKept({
            candidates: slotItems.map(({ id }) => id),
            vector: (id) => vector(member, id),
            group: (id) => byId.get(id)!.set,
            directions,
            required: members.length,
          })
          return {
            all: slotItems.map(({ id }) => id),
            kept: slotItems.map(({ id }) => id).filter((id) => kept.has(id)),
          }
        })
      )
      removedTotal += domains
        .flat()
        .reduce((sum, { all, kept }) => sum + all.length - kept.length, 0)
      const optimum = (pick: 'all' | 'kept') => {
        let best = Number.NEGATIVE_INFINITY
        const assign = (m: number, picked: string[][]) => {
          if (m === members.length) {
            const input = new Float64Array(keys.length)
            picked.forEach((ids, j) =>
              ids.forEach((id) =>
                vector(members[j], id).forEach((x, k) => {
                  input[k] += x
                })
              )
            )
            if (value(constraint, input) >= minimum)
              best = Math.max(best, value(objective, input))
            return
          }
          const used = new Set(picked.flat())
          for (const a of domains[m][0][pick])
            for (const b of domains[m][1][pick]) {
              if (used.has(a) || used.has(b)) continue
              if (!setsOk(members[m], [a, b])) continue
              assign(m + 1, [...picked, [a, b]])
            }
        }
        assign(0, [])
        return best
      }
      expect(optimum('kept')).toBe(optimum('all'))
    }
    expect(removedTotal).toBeGreaterThan(0)
  }, 120000)

  it('treats inputs of unknown direction as requiring equality', () => {
    const kept = dominanceKept({
      candidates: ['a', 'b', 'c', 'd', 'e'],
      vector: (id) => Float64Array.of(id === 'a' ? 1 : 2, id === 'a' ? 5 : 3),
      group: () => 'X',
      directions: Int8Array.of(1, 2),
      required: 2,
    })
    // `a` is better on the unknown input, so nothing dominates it
    expect(kept.has('a')).toBe(true)
    // b..e are equal: the first two stay as witnesses for the rest
    expect([...kept].filter((id) => id !== 'a')).toHaveLength(2)
  })
})
