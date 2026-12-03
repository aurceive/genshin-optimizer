import { z } from 'zod'
import type { SearchAssignment } from './teamSearchTypes'

export type RegionVariable = {
  member: string
  slot: number
  candidates: readonly string[]
  groups?: readonly string[]
  priority?: number
}

export type SearchRange = [number, number]
export type SearchRegion = SearchRange[]
export type SearchAddress = { model: string; index: string }

/** Cartesian addresses describe candidates, not necessarily valid teams. */
export function createSearchSpace(
  input: readonly RegionVariable[],
  context?: string
) {
  return buildSearchSpace(input, context)
}

const serializedSpace = z
  .object({
    variables: z.array(
      z
        .object({
          member: z.string(),
          slot: z.number(),
          candidates: z.array(z.string()),
          groups: z.array(z.string()).optional(),
          priority: z.number().optional(),
        })
        .passthrough()
    ),
    context: z.string().optional(),
  })
  .strict()

/** Reopen the exact model identity carried by a persisted search state. */
export function restoreSearchSpace(identity: string) {
  const parsed: unknown = JSON.parse(identity)
  if (JSON.stringify(parsed) !== identity)
    throw new Error('Invalid search model')
  const { variables, context } = serializedSpace.parse(parsed)
  return buildSearchSpace(variables, context, identity)
}

function buildSearchSpace(
  input: readonly RegionVariable[],
  context?: string,
  restoredIdentity?: string
) {
  const variables = input.map((variable) => ({
    ...variable,
    candidates: [...variable.candidates],
    ...(variable.groups && { groups: [...variable.groups] }),
  }))
  if (!variables.length) throw new Error('Search requires variables')
  const slots = new Set<string>()
  const indices = variables.map(
    ({ member, slot, candidates, groups, priority }) => {
      const key = JSON.stringify([member, slot])
      if (
        typeof member !== 'string' ||
        !member ||
        !Number.isSafeInteger(slot) ||
        slot < 0 ||
        slot >= 0xffffffff ||
        slots.has(key)
      )
        throw new Error(`Invalid or duplicate variable ${key}`)
      slots.add(key)
      if (candidates.some((id) => typeof id !== 'string'))
        throw new Error(`Invalid candidate in ${key}`)
      if (new Set(candidates).size !== candidates.length)
        throw new Error(`Duplicate candidate in ${key}`)
      if (
        groups &&
        (groups.length !== candidates.length ||
          groups.some((group) => typeof group !== 'string'))
      )
        throw new Error(`Invalid candidate groups in ${key}`)
      if (priority !== undefined && !Number.isFinite(priority))
        throw new Error(`Invalid priority in ${key}`)
      return new Map(candidates.map((id, i) => [id, i]))
    }
  )
  const identity = restoredIdentity ?? JSON.stringify({ variables, context })
  const zero = BigInt(0)
  const one = BigInt(1)
  const total = variables.reduce(
    (product, variable) => product * BigInt(variable.candidates.length),
    one
  )

  function addressOf(point: readonly number[]): SearchAddress {
    if (point.length !== variables.length) throw new Error('Invalid point')
    let index = zero
    for (const [i, coordinate] of point.entries()) {
      const length = variables[i].candidates.length
      if (
        !Number.isSafeInteger(coordinate) ||
        coordinate < 0 ||
        coordinate >= length
      )
        throw new Error('Invalid point coordinate')
      index = index * BigInt(length) + BigInt(coordinate)
    }
    return { model: identity, index: index.toString() }
  }

  function pointAt(address: SearchAddress): number[] {
    if (address.model !== identity) throw new Error('Search domains changed')
    if (!/^(0|[1-9]\d*)$/.test(address.index))
      throw new Error('Invalid search address')
    let index = BigInt(address.index)
    if (index >= total) throw new Error('Search address outside model')
    const point = Array<number>(variables.length)
    for (let i = variables.length - 1; i >= 0; i--) {
      const base = BigInt(variables[i].candidates.length)
      point[i] = Number(index % base)
      index /= base
    }
    return point
  }

  function assignmentAt(address: SearchAddress): SearchAssignment {
    const point = pointAt(address)
    const assignment: SearchAssignment = Object.create(null)
    variables.forEach(({ member, slot, candidates }, i) => {
      ;(assignment[member] ??= [])[slot] = candidates[point[i]]
    })
    return assignment
  }

  function addressOfAssignment(assignment: SearchAssignment): SearchAddress {
    const expectedMembers = new Set(variables.map(({ member }) => member))
    if (Object.keys(assignment).some((member) => !expectedMembers.has(member)))
      throw new Error('Unexpected assignment member')
    const point = variables.map(({ member, slot }, i) => {
      const id = assignment[member]?.[slot]
      const coordinate = indices[i].get(id)
      if (coordinate === undefined) throw new Error('Assignment outside model')
      return coordinate
    })
    for (const [member, ids] of Object.entries(assignment)) {
      const maxSlot = Math.max(
        ...variables
          .filter((variable) => variable.member === member)
          .map(({ slot }) => slot)
      )
      if (
        !Array.isArray(ids) ||
        ids.length > maxSlot + 1 ||
        ids.some((_, slot) => !slots.has(JSON.stringify([member, slot])))
      )
        throw new Error('Unexpected assignment slot')
    }
    return addressOf(point)
  }

  function validateRegion(region: readonly (readonly [number, number])[]) {
    if (region.length !== variables.length)
      throw new Error('Invalid search frontier')
    for (let i = 0; i < region.length; i++) {
      const range = region[i]
      if (!Array.isArray(range) || range.length !== 2)
        throw new Error('Invalid search frontier')
      const [start, end] = range
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end > variables[i].candidates.length
      )
        throw new Error('Invalid search frontier')
    }
  }

  function regionSize(region: readonly (readonly [number, number])[]): bigint {
    validateRegion(region)
    return region.reduce(
      (product, [start, end]) => product * BigInt(end - start),
      one
    )
  }

  function regionsOverlap(
    a: readonly (readonly [number, number])[],
    b: readonly (readonly [number, number])[]
  ): boolean {
    validateRegion(a)
    validateRegion(b)
    return a.every(
      ([start, end], i) => Math.max(start, b[i][0]) < Math.min(end, b[i][1])
    )
  }

  return {
    identity,
    total,
    addressOf,
    pointAt,
    assignmentAt,
    addressOfAssignment,
    validateRegion,
    regionSize,
    regionsOverlap,
  }
}
