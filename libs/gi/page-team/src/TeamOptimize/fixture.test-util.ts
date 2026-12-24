import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'

const burst = {
  name: 'burst',
  description: undefined,
  targets: [
    {
      weight: 1,
      path: ['burst', 'skillDmg'],
      hitMode: 'avgHit' as const,
      bonusStats: {},
      description: '',
    },
  ],
}

/** Two members with a weapon and five artifacts on each. */
export function teamFixture() {
  const database = new ArtCharDatabase(1, new SandboxStorage({}))
  const members = (['Mitya', 'Odette'] as const).map((key, i) => {
    database.chars.set(key, {
      key,
      level: 90,
      ascension: 6,
      constellation: 0,
      talent: { auto: 9, skill: 9, burst: 9 },
    })
    const weaponId = database.weapons.new({
      key: i ? 'FavoniusSword' : 'MagicGuide',
      level: 90,
      ascension: 6,
      refinement: 1,
      location: key,
      lock: false,
    })
    const artifactIds = allArtifactSlotKeys.map((slotKey, index) =>
      database.arts.new({
        setKey: 'WanderersTroupe',
        slotKey,
        rarity: 5,
        level: 20,
        mainStatKey: (['hp', 'atk', 'atk_', 'atk_', 'critRate_'] as const)[
          index
        ],
        substats: [],
        location: key,
        lock: false,
      })
    )
    const teamCharId = database.teamChars.new(key, {
      customMultiTargets: [burst],
    })
    return { key, teamCharId, weaponId, artifactIds }
  })
  const teamId = database.teams.new({
    loadoutData: members.map(({ teamCharId }) => ({
      teamCharId,
      buildType: 'equipped' as const,
      buildId: '',
      buildTcId: '',
      compare: false,
      compareType: 'equipped' as const,
      compareBuildId: '',
      compareBuildTcId: '',
    })),
  })
  return { database, teamId, members }
}
