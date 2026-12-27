import type {
  ArtifactSlotKey,
  MainStatKey,
  SubstatKey,
} from '@genshin-optimizer/gi/consts'
import type { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { compileUpgradeTarget } from '@genshin-optimizer/gi/ui'
import { refitBuilds } from '@genshin-optimizer/gi/upopt'
import { teamFixture } from './fixture.test-util'
import type { TeamSearchConfig } from './targets'
import {
  findTeamUpgrades,
  type MemberUpgrades,
  memberUpgradeInputs,
  TeamUpgradeList,
  teamUpgradesKey,
} from './teamUpgrades'

function artifact(
  database: ArtCharDatabase,
  slotKey: ArtifactSlotKey,
  mainStatKey: MainStatKey,
  level = 0,
  location: '' | 'Mitya' | 'Odette' | 'Nilou' = ''
) {
  const substats: SubstatKey[] = ['critDMG_', 'atk_', 'def_', 'enerRech_']
  return database.arts.new({
    setKey: 'WanderersTroupe',
    slotKey,
    rarity: 5,
    level,
    mainStatKey,
    substats: substats.map((key) => ({ key, value: 5.8 })),
    location,
    lock: false,
  })
}

/** Without workers, so it is done at once. */
function find(
  database: ArtCharDatabase,
  teamId: string,
  config: TeamSearchConfig
) {
  let found: MemberUpgrades[] = []
  const progress: number[] = []
  const errors: string[] = []
  findTeamUpgrades(
    database,
    teamId,
    config,
    {
      onProgress: (done) => progress.push(done),
      onDone: (members) => {
        found = members
      },
      onError: (characterKey) => errors.push(characterKey),
    },
    {
      compile: (database, teamId, id, target, { onDone, constraints }) => {
        onDone(compileUpgradeTarget(database, teamId, id, target, constraints))
        return () => {}
      },
      refit: (input, { onDone }) => {
        onDone(refitBuilds(input))
        return () => {}
      },
    }
  )
  return { found, progress, errors }
}

const all = { teamCharIds: [], slotKeys: [] }

it('takes what the filters of the team leave to a member', () => {
  const { database, teamId, members } = teamFixture()
  const free = artifact(database, 'plume', 'atk')
  const finished = artifact(database, 'plume', 'atk', 20)
  const mainStat = artifact(database, 'sands', 'hp_')
  const elsewhere = artifact(database, 'flower', 'hp', 0, 'Nilou')
  database.teams.set(teamId, {
    teamOptimize: {
      constraints: [],
      artifactFilters: {
        ...database.teams.getArtifactFilters(teamId),
        excludedLocations: ['Nilou'],
      },
    },
  })
  const { optConfigId } = database.teamChars.get(members[0].teamCharId)!
  database.optConfigs.set(optConfigId, {
    mainStatKeys: { sands: ['atk_'], goblet: ['atk_'], circlet: ['critRate_'] },
  })
  const [first, second] = memberUpgradeInputs(database, teamId)
  const upgrades = ({ input }: typeof first) =>
    input.upgrades.map(({ art }) => art.id)
  expect(upgrades(first)).toEqual([free])
  expect(upgrades(second)).toContain(mainStat)
  expect(upgrades(second)).not.toContain(elsewhere)
  // finished artifacts, but for those of the other member
  const pool = first.input.pool.map(({ id }) => id)
  expect(pool).toContain(finished)
  expect(pool).toContain(members[0].artifactIds[0])
  expect(pool).not.toContain(members[1].artifactIds[0])
})

it('lists an artifact once, for the member that gains most from it', () => {
  const { database, teamId, members } = teamFixture()
  const goblet = artifact(database, 'goblet', 'cryo_dmg_')
  const circlet = artifact(database, 'circlet', 'critRate_')
  const { found, progress, errors } = find(database, teamId, {
    objective: { expression: '[Mitya: burst] + [Odette: burst]' },
    constraints: [],
  })
  expect(errors).toEqual([])
  expect(progress.at(-1)).toBe(1)
  expect(found.map(({ teamCharId }) => teamCharId)).toEqual(
    members.map(({ teamCharId }) => teamCharId)
  )
  const slotOf = (id: string) => database.arts.get(id)?.slotKey
  const gainOf = ({ calc }: MemberUpgrades, id: string) => {
    const { result } = calc.candidates.find(
      ({ info }) => info.type === 'levelUp' && info.artifactId === id
    ) ?? { result: { p: 0, upAvg: 0 } }
    return (result.p * result.upAvg) / calc.obj.threshold[0]
  }
  const list = new TeamUpgradeList(found, slotOf, all)
  const listed = list.slice(0, 10).map(({ member, ix }) => {
    const { info } = member.calc.candidates[ix]
    if (info.type !== 'levelUp') throw new Error('Not an upgrade')
    return { id: info.artifactId, member }
  })
  expect(list.total).toBe(listed.length)
  expect(listed.map(({ id }) => id).sort()).toEqual([goblet, circlet].sort())
  const gains = listed.map(({ id, member }) => gainOf(member, id))
  expect(gains).toEqual([...gains].sort((a, b) => b - a))
  for (const { id, member } of listed)
    expect(gainOf(member, id)).toBe(
      Math.max(...found.map((other) => gainOf(other, id)))
    )

  // the same in parts, or of one member and slot only
  const again = new TeamUpgradeList(found, slotOf, all)
  expect([...again.slice(0, 1), ...again.slice(1, 9)]).toEqual(
    list.slice(0, 10)
  )
  for (const member of found) {
    const own = new TeamUpgradeList(found, slotOf, {
      teamCharIds: [member.teamCharId],
      slotKeys: ['circlet'],
    })
    expect(own.slotTotals.goblet + own.slotTotals.circlet).toBe(
      member.calc.candidates.length
    )
    expect(own.slice(0, 9)).toHaveLength(own.total)
    for (const { member: other } of own.slice(0, 9)) expect(other).toBe(member)
  }
})

it('lists nothing that misses a minimum of the team', () => {
  const { database, teamId } = teamFixture()
  artifact(database, 'circlet', 'critRate_')
  const objective = { expression: '[Mitya: burst] + [Odette: burst]' }
  const count = (minimum: number) =>
    find(database, teamId, {
      objective,
      constraints: [{ target: { expression: '[Mitya: burst]' }, minimum }],
    }).found.reduce((sum, { calc }) => sum + calc.candidates.length, 0)
  expect(count(0)).toBeGreaterThan(0)
  expect(count(1e12)).toBe(0)
})

it('goes on without a member that failed', () => {
  const { database, teamId, members } = teamFixture()
  artifact(database, 'circlet', 'critRate_')
  const errors: string[] = []
  let done: MemberUpgrades[] | undefined
  findTeamUpgrades(
    database,
    teamId,
    { objective: { expression: '1' }, constraints: [] },
    {
      onProgress: () => {},
      onDone: (members) => {
        done = members
      },
      onError: (characterKey, message) =>
        errors.push(`${characterKey} ${message}`),
    },
    {
      compile: (_database, _teamId, _id, _target, { onError }) => {
        onError('broken')
        return () => {}
      },
    }
  )
  expect(errors).toEqual(members.map(({ key }) => `${key} broken`))
  expect(done).toEqual([])
})

it('notices when a build changes, but not when an artifact is leveled up', () => {
  const { database, teamId } = teamFixture()
  const free = artifact(database, 'plume', 'atk')
  const key = () => teamUpgradesKey(database, teamId, undefined)
  const before = key()
  database.arts.set(free, { level: 8 })
  expect(key()).toBe(before)
  database.arts.set(free, { location: 'Mitya' })
  expect(key()).not.toBe(before)
})
