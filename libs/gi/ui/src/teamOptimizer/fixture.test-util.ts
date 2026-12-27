import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import type { SearchPort } from '@genshin-optimizer/gi/team-solver'
import { createSearchHost } from '@genshin-optimizer/gi/team-solver'
import { createTeamEvaluator } from './evaluator'
import { createTeamSearchHost } from './searchTeamHost'
import type { TeamSearchPort } from './searchTeamOffThread'

/** A team of four, each member with a weapon, five artifacts and a target. */
export function teamFixture() {
  const db = new ArtCharDatabase(1, new SandboxStorage({}))
  const chars = [
    ['Mitya', 'MagicGuide'],
    ['Odette', 'FavoniusSword'],
    ['Valeriy', 'FavoniusSword'],
    ['Sucrose', 'MagicGuide'],
  ] as const
  const ids = chars.map(([key, weapon]) => {
    db.chars.set(key, {
      key,
      level: 90,
      ascension: 6,
      constellation: 0,
      talent: { auto: 9, skill: 9, burst: 9 },
    })
    db.weapons.new({
      key: weapon,
      level: 90,
      ascension: 6,
      refinement: 1,
      location: key,
      lock: false,
    })
    for (const [index, slotKey] of allArtifactSlotKeys.entries())
      db.arts.new({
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
    return db.teamChars.new(key, {
      customMultiTargets: [
        {
          name: 'dmg',
          description: undefined,
          targets: [
            {
              weight: 1,
              path: key === 'Mitya' ? ['burst', 'skillDmg'] : ['normal', '0'],
              hitMode: 'avgHit',
              bonusStats: {},
              description: '',
            },
          ],
        },
      ],
    })
  })
  const teamId = db.teams.new({
    loadoutData: ids.map((teamCharId) => ({
      teamCharId,
      buildType: 'equipped',
      buildId: '',
      buildTcId: '',
      compare: false,
      compareType: 'equipped',
      compareBuildId: '',
      compareBuildTcId: '',
    })),
  })
  const target = { teamCharId: ids[0], customTarget: 'dmg' }
  const create = () => createTeamEvaluator(db, teamId, target, [])
  return { db, ids, teamId, target, create }
}

/** A search thread that runs in this one. */
export function hostedWorker(): SearchPort {
  let ended = false
  const { handle, stop } = createSearchHost((reply) => {
    if (!ended) port.onmessage?.({ data: reply } as never)
  })
  const port: SearchPort = {
    postMessage: (command) =>
      void setTimeout(() => !ended && void handle(command), 0),
    terminate: () => {
      ended = true
      stop()
    },
    onmessage: null,
    onerror: null,
  }
  return port
}

/** A worker that runs in this thread, with messages copied as between two. */
export function hostedTeamWorker(
  terminate: () => void = () => {}
): TeamSearchPort {
  const handle = createTeamSearchHost(
    (reply) => port.onmessage?.({ data: structuredClone(reply) } as never),
    hostedWorker
  )
  const port: TeamSearchPort = {
    postMessage: (command) => {
      const data = structuredClone(command)
      setTimeout(() => void handle(data), 0)
    },
    terminate,
    onmessage: null,
    onerror: null,
  }
  return port
}
