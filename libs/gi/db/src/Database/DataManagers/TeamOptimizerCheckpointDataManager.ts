import type { DBStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { IGOOD } from '@genshin-optimizer/gi/good'
import { z } from 'zod'
import type { ArtCharDatabase } from '../ArtCharDatabase'
import { DataManager } from '../DataManager'
import { GOSource, type IGO, type ImportResult } from '../exim'

const nonempty = z.string().min(1)
const count = z.number().int().nonnegative().safe()
/** A member's custom target, or a team expression over them. */
const targetSchema = z.union([
  z.object({ teamCharId: nonempty, customTarget: nonempty }).strict(),
  z.object({ expression: nonempty }).strict(),
])
const memberOf = (target: z.infer<typeof targetSchema>) =>
  'teamCharId' in target ? target.teamCharId : undefined
const regionStateSchema = z
  .object({
    domains: nonempty,
    frontier: z.array(z.array(z.tuple([count, count]))),
    /** Upper bound of the objective in each frontier region. */
    bounds: z.array(z.number().finite()).optional(),
    counts: z
      .object({
        regions: count,
        incompatible: count,
        setRejected: count,
        verified: count,
        infeasible: count,
        maxFixed: count,
        matchingPrunedItems: count.optional(),
        setPrunedItems: count.optional(),
        groupSplits: count.optional(),
        boundRejected: count.optional(),
        boundPrunedItems: count.optional(),
      })
      .strict(),
    accounting: z
      .object({
        total: z.string().regex(/^(0|[1-9]\d*)$/),
        checked: z.string().regex(/^(0|[1-9]\d*)$/),
        excluded: z.string().regex(/^(0|[1-9]\d*)$/),
        remaining: z.string().regex(/^(0|[1-9]\d*)$/),
      })
      .strict()
      .optional(),
    best: z
      .object({
        assignment: z.record(
          nonempty,
          z.array(nonempty).length(allArtifactSlotKeys.length)
        ),
        evaluation: z
          .object({
            objective: z.number().finite(),
            constraints: z.array(z.number().finite()),
            feasible: z.boolean().refine((value) => value),
          })
          .strict(),
      })
      .strict()
      .optional(),
  })
  .strict()

const regionFields = {
  version: z.literal(6),
  teamId: nonempty,
  algorithm: z.literal('constructive-regions-v5'),
  config: z
    .object({
      objective: targetSchema,
      constraints: z.array(
        z
          .object({ target: targetSchema, minimum: z.number().finite() })
          .strict()
      ),
    })
    .strict(),
  state: regionStateSchema,
  elapsedMs: z.number().finite().nonnegative(),
  timestamp: count,
}

const regionCheckpointSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        ...regionFields,
        status: z.enum(['running', 'exhausted', 'budget', 'cancelled']),
        failureMessage: z.never().optional(),
      })
      .strict(),
    z
      .object({
        ...regionFields,
        status: z.literal('failed'),
        failureMessage: nonempty,
      })
      .strict(),
  ])
  .refine(({ config, state, status }) => {
    if (!state.accounting) return false
    const { total, checked, excluded, remaining } = state.accounting
    if (
      ![total, checked, excluded, remaining].every((value) =>
        /^(0|[1-9]\d*)$/.test(value)
      ) ||
      BigInt(checked) !== BigInt(state.counts.verified) ||
      BigInt(checked) + BigInt(excluded) + BigInt(remaining) !== BigInt(total)
    )
      return false
    if (status === 'exhausted' && state.frontier.length) return false
    if (state.bounds && state.bounds.length !== state.frontier.length)
      return false
    if (!state.best) return true
    const assignments = Object.values(state.best.assignment)
    const ids = assignments.flat()
    return (
      assignments.length === 4 &&
      new Set(ids).size === ids.length &&
      state.best.evaluation.constraints.length === config.constraints.length &&
      [config.objective, ...config.constraints.map(({ target }) => target)]
        .map(memberOf)
        .every((id) => id === undefined || id in state.best!.assignment)
    )
  })

/** Saved frontier and incumbent of the constructive region search. */
export type TeamRegionCheckpoint = z.infer<typeof regionCheckpointSchema>
export type StoredTeamOptimizerCheckpoint = TeamRegionCheckpoint

const storedCheckpointSchema = regionCheckpointSchema

/**
 * Saved searches share the browser's ~5 MB localStorage with the whole database.
 * When it fills up, every later save in the app fails, so saved searches are
 * kept within this budget (in characters) and count; the oldest go first.
 */
export const TEAM_CHECKPOINT_STORAGE_BUDGET = 1_000_000
export const TEAM_CHECKPOINT_MAX_RUNS = 8

const storagePrefix = 'teamOptimizerCheckpoint_'
const idPattern = /^teamOptimizerCheckpoint_\d+$/

export class TeamOptimizerCheckpointDataManager extends DataManager<
  string,
  'teamOptimizerCheckpoints',
  StoredTeamOptimizerCheckpoint,
  StoredTeamOptimizerCheckpoint,
  ArtCharDatabase
> {
  /**
   * The last entry this manager wrote. A running search replaces its own entry
   * again and again, and parsing it anew each time would freeze the page.
   */
  private written?: { raw: string; value: StoredTeamOptimizerCheckpoint }

  constructor(database: ArtCharDatabase) {
    super(database, 'teamOptimizerCheckpoints')
    for (const key of database.storage.keys)
      if (key.startsWith(storagePrefix)) this.set(key, {})
    const invalid = this.invalidStorageEntries
    if (invalid.length)
      console.warn(
        'Invalid team optimizer checkpoints preserved in storage:',
        invalid
      )
  }

  override validate(obj: unknown): StoredTeamOptimizerCheckpoint | undefined {
    const result = storedCheckpointSchema.safeParse(obj)
    return result.success ? result.data : undefined
  }

  override getStorage(key: string): StoredTeamOptimizerCheckpoint {
    const raw = this.database.storage.getString(key)
    if (raw === undefined) return super.getStorage(key)
    const result = this.inspectRaw(raw)
    if ('error' in result)
      throw new Error(`Invalid checkpoint ${key}: ${result.error}`)
    return result.value
  }

  /** Characters this saved search occupies in storage. */
  storedSize(key: string): number {
    return this.database.storage.getString(key)?.length ?? 0
  }

  /**
   * Removes the oldest saved searches until the rest, plus `reserve` characters
   * for a search about to be written, fit the storage budget. `keep` is never
   * removed. Returns the removed IDs.
   */
  prune(
    keep?: string,
    reserve = 0,
    budget = TEAM_CHECKPOINT_STORAGE_BUDGET,
    maxRuns = TEAM_CHECKPOINT_MAX_RUNS
  ): string[] {
    const others = this.entries
      .filter(([id]) => id !== keep)
      .sort((a, b) => b[1].timestamp - a[1].timestamp)
    let used = reserve
    let runs = keep === undefined ? 0 : 1
    const removed: string[] = []
    for (const [id] of others) {
      const size = this.storedSize(id)
      if (used + size <= budget && runs < maxRuns) {
        used += size
        runs++
      } else {
        this.remove(id)
        removed.push(id)
      }
    }
    return removed
  }

  /** Invalid entries remain in storage and can be inspected or recovered by the caller. */
  get invalidStorageEntries(): { key: string; error: string }[] {
    return this.database.storage.keys.flatMap((key) => {
      if (!key.startsWith(storagePrefix)) return []
      const raw = this.database.storage.getString(key)
      if (raw === undefined) return []
      if (!idPattern.test(key)) return [{ key, error: 'Invalid checkpoint ID' }]
      const result = this.inspectRaw(raw)
      return 'error' in result ? [{ key, error: result.error }] : []
    })
  }

  /** Refuse to overwrite unknown data when moving cached runs to another store. */
  assertCanSaveTo(storage: DBStorage): void {
    for (const key of this.keys) {
      const raw = storage.getString(key)
      if (raw !== undefined && 'error' in this.inspectRaw(raw))
        throw new Error(
          `Cannot overwrite invalid team optimizer checkpoint ${key}`
        )
    }
  }

  override saveStorageEntry(
    key: string,
    cached: StoredTeamOptimizerCheckpoint
  ): void {
    const raw = this.database.storage.getString(key)
    if (raw !== undefined && 'error' in this.inspectRaw(raw))
      throw new Error(
        `Cannot overwrite invalid team optimizer checkpoint ${key}`
      )
    super.saveStorageEntry(key, cached)
    const saved = this.database.storage.getString(key)
    this.written =
      saved === undefined
        ? undefined
        : { raw: saved, value: this.deCache(cached) }
  }

  override set(
    key: string,
    value:
      | Partial<StoredTeamOptimizerCheckpoint>
      | ((
          value: StoredTeamOptimizerCheckpoint
        ) => Partial<StoredTeamOptimizerCheckpoint> | void | false),
    notify = true
  ): boolean {
    // DBStorage.get deletes malformed JSON, so inspect it without invoking get.
    const raw = this.database.storage.getString(key)
    if (
      !idPattern.test(key) ||
      (raw !== undefined && 'error' in this.inspectRaw(raw))
    ) {
      this.trigger(key, 'invalid', value)
      return false
    }
    return super.set(key, value, notify)
  }

  private inspectRaw(
    raw: string
  ): { value: StoredTeamOptimizerCheckpoint } | { error: string } {
    if (this.written?.raw === raw) return { value: this.written.value }
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      return { error: 'Malformed JSON' }
    }
    const validated = this.validate(value)
    return validated
      ? { value: validated }
      : { error: 'Invalid checkpoint schema' }
  }

  new(value: StoredTeamOptimizerCheckpoint): string | undefined {
    const id = this.generateKey(
      new Set(
        this.database.storage.keys.filter((key) =>
          key.startsWith(storagePrefix)
        )
      )
    )
    return this.set(id, value) ? id : undefined
  }

  override importGOOD(good: IGOOD & IGO, _result: ImportResult): void {
    const entries = good[this.dataKey]
    if (good.source !== GOSource || !Array.isArray(entries)) return
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        this.trigger('', 'invalid', entry)
        continue
      }
      const { id, ...value } = entry
      if (typeof id !== 'string' || !this.validate(value)) {
        this.trigger(typeof id === 'string' ? id : '', 'invalid', entry)
        continue
      }
      this.set(id, value)
    }
  }
}
