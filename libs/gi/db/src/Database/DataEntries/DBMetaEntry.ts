import type { Database } from '@genshin-optimizer/common/database'
import {
  allGenderKeys,
  type GenderKey,
  isCharacterKey,
} from '@genshin-optimizer/gi/consts'
import type { IGOOD } from '@genshin-optimizer/gi/good'
import { z } from 'zod'
import type { ArtCharDatabase } from '../ArtCharDatabase'
import { DataEntry } from '../DataEntry'
import type { IGO, ImportResult } from '../exim'

// Schema with defaults - single source of truth
// Uses .catch() to provide fallback values for invalid data
const createDbMetaSchema = (defaultName: string) =>
  z.object({
    name: z.string().catch(defaultName),
    lastEdit: z.number().catch(0),
    gender: z
      .enum(allGenderKeys as unknown as [GenderKey, ...GenderKey[]])
      .catch('F'),
    optCharKey: z
      .string()
      .optional()
      .transform((k) => (k && isCharacterKey(k) ? k : undefined)),
  })

/**
 * Building a schema is expensive, and this entry is validated after every
 * change in the database: thousands of times during an import.
 */
const schemas = new Map<string, ReturnType<typeof createDbMetaSchema>>()
function dbMetaSchema(defaultName: string) {
  let schema = schemas.get(defaultName)
  if (!schema) {
    schema = createDbMetaSchema(defaultName)
    schemas.set(defaultName, schema)
  }
  return schema
}

// Type derived from schema
export type IDBMeta = z.infer<ReturnType<typeof createDbMetaSchema>>

export class DBMetaEntry extends DataEntry<
  'dbMeta',
  'dbMeta',
  IDBMeta,
  IDBMeta
> {
  constructor(database: ArtCharDatabase) {
    const defaultName = (db: Database) => `Database ${db.storage.getDBIndex()}`
    super(
      database,
      'dbMeta',
      (db) => dbMetaSchema(defaultName(db)).parse({}),
      'dbMeta'
    )
  }
  override validate(obj: unknown): IDBMeta | undefined {
    const defaultName = `Database ${this.database.storage.getDBIndex()}`
    const result = dbMetaSchema(defaultName).safeParse(obj)
    return result.success ? result.data : undefined
  }
  override importGOOD(go: IGO & IGOOD, _result: ImportResult): void {
    const data = go[this.dataKey]
    if (data) {
      // Don't copy over lastEdit data
      const { lastEdit, ...rest } = data as IDBMeta
      this.set(rest)
    }
  }
}
