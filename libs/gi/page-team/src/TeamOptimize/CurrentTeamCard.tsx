import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import type { dataContextObj, TeamData } from '@genshin-optimizer/gi/ui'
import { DataContext, getTeamDataCalc } from '@genshin-optimizer/gi/ui'
import { Grid } from '@mui/material'
import { useMemo } from 'react'
import { OptCharacterCard } from '../CharacterDisplay/Tabs/TabOptimize/Components/OptCharacterCard'

/** Compact view of the members' current builds, as in the single optimizer. */
export default function CurrentTeamCard({ teamId }: { teamId: string }) {
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const teamData = useMemo(() => {
    const result: TeamData = {}
    for (const loadout of team?.loadoutData ?? []) {
      if (!loadout) continue
      const key = database.teamChars.get(loadout.teamCharId)?.key
      const data =
        key &&
        getTeamDataCalc(database, teamId, gender, loadout.teamCharId)?.[key]
      if (key && data) result[key] = data
    }
    return result
  }, [database, gender, team, teamId])
  return (
    <Grid container columns={{ xs: 1, sm: 2, lg: 4 }} spacing={1}>
      {(team?.loadoutData ?? []).map((loadout, index) => (
        <Grid item xs={1} key={loadout?.teamCharId ?? index}>
          {loadout && <MemberCard loadout={loadout} teamData={teamData} />}
        </Grid>
      ))}
    </Grid>
  )
}

function MemberCard({
  loadout,
  teamData,
}: {
  loadout: LoadoutDatum
  teamData: TeamData
}) {
  const database = useDatabase()
  const characterKey = database.teamChars.get(loadout.teamCharId)?.key
  const data = characterKey ? teamData[characterKey]?.target : undefined
  const context: dataContextObj | undefined = useMemo(
    () => (data ? { data, teamData, compareData: undefined } : undefined),
    [data, teamData]
  )
  if (!context || !characterKey) return null
  return (
    <DataContext.Provider value={context}>
      <OptCharacterCard characterKey={characterKey} />
    </DataContext.Provider>
  )
}
