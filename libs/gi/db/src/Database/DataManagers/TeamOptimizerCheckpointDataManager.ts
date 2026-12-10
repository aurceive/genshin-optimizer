import type { DBStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { IGOOD } from '@genshin-optimizer/gi/good'
import { z } from 'zod'
import type { ArtCharDatabase } from '../ArtCharDatabase'
import { DataManager } from '../DataManager'
import { GOSource, type IGO, type ImportResult } from '../exim'

const nonempty = z.string().min(1)
const count = z.number().int().nonnegative().safe()
const targetSchema = z
  .object({ teamCharId: nonempty, customTarget: nonempty })
  .strict()
const configSchema = z
  .object({
    objective: targetSchema,
    constraints: z.array(
      z.object({ target: targetSchema, minimum: z.number().finite() }).strict()
    ),
    options: z
      .object({
        maxCandidates: z.number().int().positive().safe(),
        progressEvery: z.number().int().positive().safe(),
        includePairs: z.boolean(),
      })
      .strict(),
  })
  .strict()
const checkpointFields = {
  version: z.literal(1),
  teamId: nonempty,
  inputFingerprint: nonempty,
  algorithm: nonempty,
  config: configSchema,
  bestAssignment: z.record(
    nonempty,
    z.array(nonempty).length(allArtifactSlotKeys.length)
  ),
  objective: z.number().finite(),
  constraintValues: z.array(z.number().finite()),
  counts: z
    .object({
      generated: count,
      rejected: count,
      estimated: count,
      verified: count,
      infeasible: count,
    })
    .strict(),
  elapsedMs: z.number().finite().nonnegative(),
  firstImprovementMs: z.number().finite().nonnegative().optional(),
  timestamp: z.number().int().nonnegative().safe(),
}
const checkpointSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        ...checkpointFields,
        status: z.enum([
          'running',
          'neighborhood-exhausted',
          'budget',
          'cancelled',
        ]),
        failureMessage: z.never().optional(),
      })
      .strict(),
    z
      .object({
        ...checkpointFields,
        status: z.literal('failed'),
        failureMessage: nonempty,
      })
      .strict(),
  ])
  .refine(
    ({
      bestAssignment,
      config,
      constraintValues,
      elapsedMs,
      firstImprovementMs,
    }) => {
      const assignments = Object.values(bestAssignment)
      const ids = assignments.flat()
      const members = Object.keys(bestAssignment)
      return (
        assignments.length > 0 &&
        new Set(ids).size === ids.length &&
        (firstImprovementMs === undefined || firstImprovementMs <= elapsedMs) &&
        constraintValues.length === config.constraints.length &&
        members.includes(config.objective.teamCharId) &&
        config.constraints.every(({ target }) =>
          members.includes(target.teamCharId)
        )
      )
    }
  )

/**
 * An incumbent and its metadata, not a saved search frontier. Artifact IDs in
 * each assignment follow allArtifactSlotKeys order. The caller must compare
 * inputFingerprint against the current snapshot, settings, and versions;
 * constraintValues are in config.constraints order. This does not save inventory.
 */
export type TeamOptimizerCheckpoint = z.infer<typeof checkpointSchema>
export type TeamOptimizerRunConfig = z.infer<typeof configSchema>

const regionStateSchema = z
  .object({
    domains: nonempty,
    frontier: z.array(z.array(z.tuple([count, count]))),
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
  version: z.union([z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  teamId: nonempty,
  algorithm: z.enum([
    'constructive-regions-v1',
    'constructive-regions-v2',
    'constructive-regions-v3',
    'constructive-regions-v4',
  ]),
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
  .refine(({ config, state, status, version, algorithm }) => {
    if (
      (version === 2 && algorithm !== 'constructive-regions-v1') ||
      (version === 3 && algorithm !== 'constructive-regions-v2') ||
      (version === 4 && algorithm !== 'constructive-regions-v3') ||
      (version === 5 && algorithm !== 'constructive-regions-v4')
    )
      return false
    if ((version === 4 || version === 5) !== !!state.accounting) return false
    if (state.accounting) {
      const { total, checked, excluded, remaining } = state.accounting
      if (
        ![total, checked, excluded, remaining].every((value) =>
          /^(0|[1-9]\d*)$/.test(value)
        ) ||
        BigInt(checked) !== BigInt(state.counts.verified) ||
        BigInt(checked) + BigInt(excluded) + BigInt(remaining) !== BigInt(total)
      )
        return false
    }
    if (status === 'exhausted' && state.frontier.length) return false
    if (!state.best) return true
    const assignments = Object.values(state.best.assignment)
    const ids = assignments.flat()
    return (
      assignments.length === 4 &&
      new Set(ids).size === ids.length &&
      state.best.evaluation.constraints.length === config.constraints.length &&
      config.objective.teamCharId in state.best.assignment &&
      config.constraints.every(
        ({ target }) => target.teamCharId in state.best!.assignment
      )
    )
  })

export type TeamRegionCheckpoint = z.infer<typeof regionCheckpointSchema>
export type StoredTeamOptimizerCheckpoint =
  | TeamOptimizerCheckpoint
  | TeamRegionCheckpoint

const storedCheckpointSchema = z.union([
  checkpointSchema,
  regionCheckpointSchema,
])

const storagePrefix = 'teamOptimizerCheckpoint_'
const idPattern = /^teamOptimizerCheckpoint_\d+$/

export class TeamOptimizerCheckpointDataManager extends DataManager<
  string,
  'teamOptimizerCheckpoints',
  StoredTeamOptimizerCheckpoint,
  StoredTeamOptimizerCheckpoint,
  ArtCharDatabase
> {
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
