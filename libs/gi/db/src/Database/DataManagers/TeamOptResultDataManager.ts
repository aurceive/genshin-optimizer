import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { z } from 'zod'
import type { ArtCharDatabase } from '../ArtCharDatabase'
import { DataManager } from '../DataManager'

const id = z.string().min(1)
const targetSchema = z.union([
  z.object({ teamCharId: id, customTarget: id }),
  // an empty expression is 0
  z.object({ expression: z.string() }),
])
const constraintSchema = z.object({ target: targetSchema, minimum: z.number() })
const assignmentSchema = z.record(
  id,
  z.array(id).length(allArtifactSlotKeys.length)
)
const valueSchema = z.object({
  objective: z.number(),
  constraints: z.array(z.number()),
})
const curveSchema = z.object({
  /** By rising stat and falling objective. */
  points: z.array(
    z.object({
      assignment: assignmentSchema,
      value: valueSchema,
      /** The value of the plotted target. */
      stat: z.number(),
      /** No team with at least this stat has a higher objective. */
      proven: z.boolean(),
    })
  ),
  /** How many of the planned values of the stat were searched. */
  done: z.number(),
  total: z.number(),
  /** Whether no team has more of the stat than the last point. */
  maximumProven: z.boolean(),
})
const resultSchema = z.object({
  teamId: id,
  config: z.object({
    objective: targetSchema,
    constraints: z.array(constraintSchema),
    /** The least level that the main stats counted as. */
    assumedLevel: z.number().optional(),
    /** What the objective was plotted against. */
    plot: targetSchema.optional(),
  }),
  status: z.enum(['proven', 'unproven', 'stopped']),
  /** Absent if no team reaches the minima, or none was found yet. */
  best: z
    .object({
      assignment: assignmentSchema,
      value: valueSchema,
    })
    .optional(),
  /** No team exceeds this value of the objective. */
  limit: z.number().optional(),
  /** The best teams for more and more of the plotted target. */
  curve: curveSchema.optional(),
  elapsedMs: z.number().nonnegative(),
  timestamp: z.number(),
})

/** A named custom target of one member, or an expression over them. */
export type TeamTargetSpec = z.infer<typeof targetSchema>
/** A target that must not fall below a value. */
export type TeamConstraint = z.infer<typeof constraintSchema>
/** How a search for a team's builds ended. */
export type TeamOptResult = z.infer<typeof resultSchema>

const storagePrefix = 'teamOptResult_'
const MAX_RESULTS = 30

/** What the team optimizer found, the latest searches only. */
export class TeamOptResultDataManager extends DataManager<
  string,
  'teamOptResults',
  TeamOptResult,
  TeamOptResult,
  ArtCharDatabase
> {
  constructor(database: ArtCharDatabase) {
    super(database, 'teamOptResults')
    for (const key of this.database.storage.keys)
      if (key.startsWith(storagePrefix) && !this.set(key, {}))
        this.database.storage.remove(key)
    this.database.teams.followAny((teamId, reason) => {
      if (reason !== 'remove') return
      for (const [key, result] of this.entries)
        if (result.teamId === teamId) this.remove(key)
    })
  }
  override validate(obj: unknown): TeamOptResult | undefined {
    const result = resultSchema.safeParse(obj)
    return result.success ? result.data : undefined
  }

  new(result: TeamOptResult): string {
    const key = this.generateKey()
    this.set(key, result)
    for (const [old] of [...this.entries]
      .sort(([, a], [, b]) => b.timestamp - a.timestamp)
      .slice(MAX_RESULTS))
      this.remove(old)
    return key
  }
}
