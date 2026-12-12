/**
 * Member envelope: exact extremes of a member's aggregated inputs over the
 * member's builds that can belong to a valid team.
 *
 * A build qualifies when its sets satisfy the member's set rules and every
 * constraint can still reach its minimum with the build's inputs fixed and all
 * other inputs ranging over their box. Any valid team's member build therefore
 * qualifies, so each aggregated input of the member lies between the returned
 * extremes. Stat extremes are found by depth-first search over the five slots;
 * after every choice the set rules are propagated to the remaining slots and
 * both the gain bound and the constraint box use only supported sets, so the
 * pruning is admissible and the extremes are exact, not estimates.
 */
export function memberEnvelope(options: {
  /** Candidates of the member's five slots. */
  slots: readonly (readonly string[])[]
  vector: (slot: number, id: string) => Float64Array
  set: (id: string) => string
  /**
   * Sound set propagation: per slot, the sets that some completion obeying the
   * set rules can use, or undefined when none exists.
   */
  supportedSets: (
    sets: readonly ReadonlySet<string>[]
  ) => readonly ReadonlySet<string>[] | undefined
  /**
   * Whether every constraint can be met when the member's inputs lie in
   * [lo, hi]; inputs of other members must be taken over their whole box.
   */
  constraintsPossible: (lo: Float64Array, hi: Float64Array) => boolean
  /**
   * The set whose piece count an input is, if any. Such inputs are bounded by
   * the set rules alone (choosing the slots that hold the set), which is exact
   * for the rules and conservative with respect to the constraints.
   */
  countedSet?: (input: number) => string | undefined
  /** Input indices to bound, with 1 for the maximum and -1 for the minimum. */
  extremes: readonly { input: number; sign: 1 | -1 }[]
  inputCount: number
}): { input: number; sign: 1 | -1; value: number }[] {
  const { slots, vector, set, supportedSets, constraintsPossible, inputCount } =
    options
  const slotSets = slots.map((ids) => new Set(ids.map(set)))
  // one object per set, so callers can cache by identity
  const single = new Map(
    slotSets.flatMap((sets) => [...sets].map((key) => [key, new Set([key])]))
  )
  const possible = (sets: readonly ReadonlySet<string>[]) => {
    const supported = supportedSets(sets)
    return !!supported && supported.every((options) => options.size > 0)
  }
  // per slot and set: the box of that set's candidates
  const setBoxes = slots.map((ids, s) => {
    const boxes = new Map<string, { lo: Float64Array; hi: Float64Array }>()
    for (const id of ids) {
      const key = set(id)
      let box = boxes.get(key)
      if (!box) {
        box = {
          lo: new Float64Array(inputCount).fill(Number.POSITIVE_INFINITY),
          hi: new Float64Array(inputCount).fill(Number.NEGATIVE_INFINITY),
        }
        boxes.set(key, box)
      }
      const values = vector(s, id)
      for (let k = 0; k < inputCount; k++) {
        if (values[k] < box.lo[k]) box.lo[k] = values[k]
        if (values[k] > box.hi[k]) box.hi[k] = values[k]
      }
    }
    return boxes
  })

  function setCountExtreme(key: string, sign: 1 | -1): number {
    let best = Number.NEGATIVE_INFINITY
    for (let mask = 0; mask < 32; mask++) {
      // slots in `mask` hold the set, the others hold any other set
      const sets = slotSets.map((options, s) =>
        mask & (1 << s)
          ? new Set([...options].filter((x) => x === key))
          : new Set([...options].filter((x) => x !== key))
      )
      if (sets.some((options) => !options.size) || !possible(sets)) continue
      let count = 0
      for (let s = 0; s < 5; s++) if (mask & (1 << s)) count++
      best = Math.max(best, sign * count)
    }
    return sign * best
  }

  return options.extremes.map(({ input, sign }) => {
    const key = options.countedSet?.(input)
    if (key !== undefined)
      return { input, sign, value: setCountExtreme(key, sign) }
    const ordered = slots.map((ids, s) =>
      ids
        .map((id) => ({ id, gain: sign * vector(s, id)[input], set: set(id) }))
        .sort((a, b) => b.gain - a.gain)
    )
    const maxGain = ordered.map((entries) => {
      const result = new Map<string, number>()
      for (const { gain, set: key } of entries)
        if (!result.has(key)) result.set(key, gain)
      return result
    })
    let best = Number.NEGATIVE_INFINITY
    // partial sums per depth, so backtracking never accumulates rounding
    const sums = Array.from({ length: 6 }, () => new Float64Array(inputCount))
    const chosen: ReadonlySet<string>[] = [...slotSets]
    const lo = new Float64Array(inputCount)
    const hi = new Float64Array(inputCount)
    const low = new Float64Array(inputCount)
    const high = new Float64Array(inputCount)
    function search(s: number, gain: number) {
      const supported = supportedSets(chosen)
      if (!supported || supported.some((options) => !options.size)) return
      lo.set(sums[s])
      hi.set(sums[s])
      for (let t = s; t < 5; t++) {
        low.fill(Number.POSITIVE_INFINITY)
        high.fill(Number.NEGATIVE_INFINITY)
        for (const key of supported[t]) {
          const box = setBoxes[t].get(key)!
          for (let k = 0; k < inputCount; k++) {
            if (box.lo[k] < low[k]) low[k] = box.lo[k]
            if (box.hi[k] > high[k]) high[k] = box.hi[k]
          }
        }
        for (let k = 0; k < inputCount; k++) {
          lo[k] += low[k]
          hi[k] += high[k]
        }
      }
      if (!constraintsPossible(lo, hi)) return
      if (s === 5) {
        best = Math.max(best, sign * sums[5][input])
        return
      }
      let suffix = 0
      for (let t = s + 1; t < 5; t++) {
        let top = Number.NEGATIVE_INFINITY
        for (const key of supported[t])
          top = Math.max(top, maxGain[t].get(key)!)
        suffix += top
      }
      for (const { id, gain: step, set: key } of ordered[s]) {
        // candidates are sorted, so no later one can beat the incumbent either
        if (gain + step + suffix <= best) break
        if (!supported[s].has(key)) continue
        const values = vector(s, id)
        for (let k = 0; k < inputCount; k++)
          sums[s + 1][k] = sums[s][k] + values[k]
        chosen[s] = single.get(key)!
        search(s + 1, gain + step)
      }
      chosen[s] = slotSets[s]
    }
    search(0, 0)
    return { input, sign, value: sign * best }
  })
}
