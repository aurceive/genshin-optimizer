import { createHash } from 'node:crypto'
import { SandboxStorage } from '@genshin-optimizer/common/database'
import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import { ArtCharDatabase } from '@genshin-optimizer/gi/db'
import { isArtifactSetCombinationAllowed } from '@genshin-optimizer/gi/solver'
import { getTeamDataCalc } from '../hooks/useTeamData'
import { createTeamArtifactFilters } from './teamArtifactFilters'

export function evaluateTeamBaseline(bytes: Buffer) {
  const input: unknown = JSON.parse(bytes.toString('utf8'))
  if (
    !input ||
    typeof input !== 'object' ||
    !('format' in input) ||
    input.format !== 'GOOD' ||
    !('source' in input) ||
    input.source !== 'Genshin Optimizer'
  )
    throw new Error('Expected a Genshin Optimizer GOOD export')

  const database = new ArtCharDatabase(1, new SandboxStorage({}))
  const imported = database.importGOOD(
    input as Parameters<ArtCharDatabase['importGOOD']>[0],
    false,
    false,
    true
  )
  const invalidCounts = {
    characters: imported.characters.invalid.length,
    weapons: imported.weapons.invalid.length,
    artifacts: imported.artifacts.invalid.length,
  }
  if (Object.values(invalidCounts).some((count) => count > 0))
    throw new Error(`Import rejected records: ${JSON.stringify(invalidCounts)}`)

  const teamId = 'team_77'
  const team = database.teams.get(teamId)
  if (!team) throw new Error(`Team ${teamId} not found after import`)
  const loadouts = team.loadoutData

  const expected = ['Mitya', 'Odette', 'Valeriy', 'Sucrose']
  const members = loadouts.map((loadout, index) => {
    if (!loadout) throw new Error(`Team slot ${index + 1} has no loadout`)
    const member = database.teamChars.get(loadout.teamCharId)
    if (!member || member.key !== expected[index])
      throw new Error(`Unexpected character in team slot ${index + 1}`)
    const config = database.optConfigs.get(member.optConfigId)
    if (!config)
      throw new Error(`Missing optimization settings for ${member.key}`)
    return { loadout, characterKey: member.key, config }
  })
  if (members.length !== expected.length)
    throw new Error('Unexpected team size')
  const filters = createTeamArtifactFilters(members)
  const usedItems = new Set<string>()
  const memberChecks = members.map(({ loadout, characterKey, config }) => {
    if (loadout.buildType === 'tc')
      throw new Error(`The loadout for ${characterKey} is not a real build`)

    const weaponId = database.teams.getLoadoutWeaponId(loadout)
    if (!weaponId || !database.weapons.get(weaponId))
      throw new Error(`Missing selected weapon for ${characterKey}`)
    if (usedItems.has(weaponId)) throw new Error(`Repeated item: ${weaponId}`)
    usedItems.add(weaponId)

    const artifacts = database.teams.getLoadoutArtifacts(loadout)
    const selected = allArtifactSlotKeys.map((slot) => {
      const art = artifacts[slot]
      if (!art || art.slotKey !== slot)
        throw new Error(`Missing ${slot} artifact for ${characterKey}`)
      if (usedItems.has(art.id)) throw new Error(`Repeated item: ${art.id}`)
      usedItems.add(art.id)
      return art
    })
    return {
      character: characterKey,
      artifactFilterViolations: selected.flatMap((art) =>
        filters.violations(art, config)
      ),
      setsAllowed: isArtifactSetCombinationAllowed(
        selected.map((art) => art.setKey),
        config.artSetExclusion
      ),
    }
  })
  const domains = members.map(({ characterKey, config }) => {
    const candidates = database.arts.values.filter(
      (art) => filters.violations(art, config).length === 0
    )
    return {
      character: characterKey,
      bySlot: Object.fromEntries(
        allArtifactSlotKeys.map((slot) => [
          slot,
          candidates.filter((art) => art.slotKey === slot).length,
        ])
      ),
    }
  })
  const combinationsBeforeSetAndUniqueness = domains
    .flatMap(({ bySlot }) => allArtifactSlotKeys.map((slot) => bySlot[slot]))
    .reduce((product, count) => product * BigInt(count), BigInt(1))

  function customTarget(character: string, name: string) {
    const loadout = loadouts.find(
      (item) => database.teamChars.get(item?.teamCharId)?.key === character
    )
    if (!loadout) throw new Error(`Missing team member: ${character}`)
    const member = database.teamChars.get(loadout.teamCharId)
    if (!member) throw new Error(`Missing team character: ${character}`)
    const indices = member.customMultiTargets.flatMap((target, index) =>
      target.name === name ? [index] : []
    )
    if (indices.length !== 1)
      throw new Error(`Expected exactly one ${name} target for ${character}`)

    const teamData = getTeamDataCalc(
      database,
      teamId,
      database.gender,
      loadout.teamCharId,
      0
    )
    const target = teamData?.[member.key]?.target
    const node = target?.data[0]?.display?.['custom']?.[indices[0]]
    if (!target || !node)
      throw new Error(`Cannot evaluate ${name} for ${character}`)
    const value = target.get(node).value
    if (!Number.isFinite(value))
      throw new Error(`Non-finite ${name} for ${character}`)
    return value
  }

  const dmgErm = customTarget('Mitya', 'DMG*ERM')
  const favProb = customTarget('Valeriy', 'Fav prob')
  const favProbMinimum = 0.9397
  return {
    inputSha256: createHash('sha256').update(bytes).digest('hex'),
    teamId,
    objective: { name: 'DMG*ERM', value: dmgErm, reported: 8267474 },
    constraint: { name: 'Fav prob', value: favProb, minimum: favProbMinimum },
    checks: {
      completeDistinctEquipment: true,
      favProb: favProb >= favProbMinimum,
      artifactFilters: memberChecks.every(
        (member) =>
          member.artifactFilterViolations.length === 0 && member.setsAllowed
      ),
    },
    memberChecks,
    domains,
    combinationsBeforeSetAndUniqueness:
      combinationsBeforeSetAndUniqueness.toString(),
  }
}
