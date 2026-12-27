import { objKeyMap } from '@genshin-optimizer/common/util'
import type { SubstatKey } from '@genshin-optimizer/gi/consts'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type {
  BuildIds,
  RefitInput,
  RefitResult,
} from '@genshin-optimizer/gi/upopt'
import type { Build, UpOptBases } from './upOpt'

const upgradeKey = (artifactId: string, affixes: SubstatKey[] = []) =>
  [artifactId, ...[...affixes].sort()].join()

/** The found builds with their artifacts, by the upgrade. */
export function toBases(
  database: Pick<ArtCharDatabase, 'arts'>,
  { upgrades }: RefitInput,
  { best, bases }: RefitResult
): UpOptBases {
  const toBuild = (ids: BuildIds): Build =>
    objKeyMap(allArtifactSlotKeys, (slot) => database.arts.get(ids[slot] ?? ''))
  const byUpgrade = new Map(
    upgrades.map(({ art, reshape }, i) => [
      upgradeKey(art.id, reshape?.affixes),
      bases[i] && toBuild(bases[i]),
    ])
  )
  return {
    best: toBuild(best),
    get: (info) =>
      byUpgrade.get(
        upgradeKey(
          info.artifactId,
          info.type === 'reshape' ? info.affixes : undefined
        )
      ),
  }
}
