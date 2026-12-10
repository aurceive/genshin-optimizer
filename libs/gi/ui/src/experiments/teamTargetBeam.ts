export type BeamCandidate = { id: string }

export type BeamVariable<T extends BeamCandidate> = {
  member: string
  slot: number
  candidates: readonly T[]
}

/**
 * Generate a bounded set of full assignments from scratch. Beam truncation
 * deliberately loses alternatives: this is not a covering or proof search.
 */
export async function constructTeamBeam<T extends BeamCandidate>(options: {
  variables: readonly BeamVariable<T>[]
  width: number
  perParent: number
  possible: (prefix: readonly T[]) => boolean
  score: (prefix: readonly T[]) => readonly number[]
  onStep?: (step: number, retained: number) => void
}): Promise<T[][]> {
  const { variables, width, perParent, possible, score, onStep } = options
  if (!variables.length) throw new Error('Beam requires variables')
  if (!Number.isSafeInteger(width) || width <= 0)
    throw new Error('Beam width must be a positive safe integer')
  if (!Number.isSafeInteger(perParent) || perParent <= 0)
    throw new Error('Beam per-parent limit must be a positive safe integer')
  const slots = new Set<string>()
  for (const variable of variables) {
    const key = JSON.stringify([variable.member, variable.slot])
    if (
      !variable.member ||
      !Number.isSafeInteger(variable.slot) ||
      variable.slot < 0 ||
      slots.has(key)
    )
      throw new Error('Invalid or duplicate beam variable')
    slots.add(key)
    if (
      new Set(variable.candidates.map(({ id }) => id)).size !==
      variable.candidates.length
    )
      throw new Error('Duplicate candidate in beam variable')
    if (variable.candidates.some(({ id }) => !id))
      throw new Error('Empty candidate ID')
  }
  let beam: T[][] = [[]]
  let scoreLength: number | undefined
  for (const [step, variable] of variables.entries()) {
    const children: {
      prefix: T[]
      score: readonly number[]
      parent: number
    }[] = []
    for (const [parent, prefix] of beam.entries()) {
      const used = new Set(prefix.map(({ id }) => id))
      for (const candidate of variable.candidates) {
        if (used.has(candidate.id)) continue
        const next = [...prefix, candidate]
        if (!possible(next)) continue
        const value = score(next)
        if (!value.length || value.some((v) => !Number.isFinite(v)))
          throw new Error('Beam score must contain finite values')
        scoreLength ??= value.length
        if (value.length !== scoreLength)
          throw new Error('Beam scores have inconsistent dimensions')
        children.push({ prefix: next, score: value, parent })
      }
    }
    children.sort((a, b) => {
      for (let i = 0; i < a.score.length; i++) {
        const difference = b.score[i] - a.score[i]
        if (difference) return difference
      }
      return 0
    })
    const retained = new Map<number, number>()
    beam = []
    for (const child of children) {
      const count = retained.get(child.parent) ?? 0
      if (count >= perParent) continue
      retained.set(child.parent, count + 1)
      beam.push(child.prefix)
      if (beam.length === width) break
    }
    onStep?.(step + 1, beam.length)
    if (!beam.length) break
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  return beam.length && beam[0].length === variables.length ? beam : []
}
