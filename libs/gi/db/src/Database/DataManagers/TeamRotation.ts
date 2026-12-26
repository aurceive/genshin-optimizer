import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import { allCharacterKeys } from '@genshin-optimizer/gi/consts'
import { z } from 'zod'
import { customTargetSchema, MAX_NAME_LENGTH } from './CustomMultiTarget'

const characterSchema = z.enum(
  allCharacterKeys as unknown as [CharacterKey, ...CharacterKey[]]
)
const buffStateSchema = z.object({
  /** Whose conditional it is; the team has the resonances and reactions. */
  owner: z.union([characterSchema, z.literal('team')]),
  /** The sheet and the name of the conditional. */
  path: z.tuple([z.string(), z.string()]),
  /** Empty when the buff is off. */
  value: z.string(),
})
const momentSchema = z
  .object({
    onField: characterSchema.optional(),
    /** Indices of `TeamRotation.buffs`; other buffs are as the team has them. */
    buffs: z.array(z.number().int().nonnegative()),
    hits: z.array(
      z.object({
        character: characterSchema,
        /** The weight is how often it hits in one rotation. */
        target: customTargetSchema,
      })
    ),
  })
  .strip()
const rotationSchema = z
  .object({
    name: z.string().transform(rotationName).pipe(z.string().min(1)),
    /** In seconds. */
    time: z.number().positive().optional().catch(undefined),
    /** Every state of a buff that some moment has, once. */
    buffs: z.array(buffStateSchema),
    moments: z.array(momentSchema),
  })
  .refine(({ buffs, moments }) =>
    moments.every((moment) => moment.buffs.every((i) => i < buffs.length))
  )

export type RotationBuffState = z.infer<typeof buffStateSchema>
/** Hits that share the buffs and the character on the field. */
export type RotationMoment = z.infer<typeof momentSchema>
/**
 * The hits of one rotation, each with the buffs at that time. Its damage is
 * `[Team: name]` in the expressions of team targets.
 */
export type TeamRotation = z.infer<typeof rotationSchema>

/** The name as it can stand in an expression. */
export function rotationName(name: string): string {
  return name
    .replace(/[[\]\s]+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim()
}

/** The valid rotations, the first of every name. */
export function validateTeamRotations(obj: unknown): TeamRotation[] {
  if (!Array.isArray(obj)) return []
  const rotations = new Map<string, TeamRotation>()
  for (const item of obj) {
    const { success, data } = rotationSchema.safeParse(item)
    if (success && !rotations.has(data.name)) rotations.set(data.name, data)
  }
  return [...rotations.values()]
}
