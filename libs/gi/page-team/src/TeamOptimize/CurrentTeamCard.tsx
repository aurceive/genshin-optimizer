import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import type { TeamCharacterContextObj } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterContext,
  TeamCharacterContext,
  useCharacter,
  useTeam,
  useTeamChar,
} from '@genshin-optimizer/gi/db-ui'
import type { dataContextObj } from '@genshin-optimizer/gi/ui'
import {
  DataContext,
  FormulaDataWrapper,
  useTeamDataNoContext,
} from '@genshin-optimizer/gi/ui'
import { Box, Grid } from '@mui/material'
import { useMemo } from 'react'
import { CustomMultiTargetButton } from '../CharacterDisplay/CustomMultiTarget/CustomMultiTargetButton'
import ArtifactSetConfig from '../CharacterDisplay/Tabs/TabOptimize/Components/ArtifactSetConfig'
import { OptCharacterCard } from '../CharacterDisplay/Tabs/TabOptimize/Components/OptCharacterCard'

/**
 * Compact view of the members' current builds, as in the single optimizer,
 * with the member settings that the team search uses.
 */
export default function CurrentTeamCard({
  teamId,
  disabled,
}: {
  teamId: string
  disabled: boolean
}) {
  const team = useTeam(teamId)
  return (
    <Grid container columns={{ xs: 1, sm: 2, lg: 4 }} spacing={1}>
      {(team?.loadoutData ?? []).map((loadout, index) => (
        <Grid item xs={1} key={loadout?.teamCharId ?? index}>
          {loadout && (
            <MemberCard teamId={teamId} loadout={loadout} disabled={disabled} />
          )}
        </Grid>
      ))}
    </Grid>
  )
}

function MemberCard({
  teamId,
  loadout,
  disabled,
}: {
  teamId: string
  loadout: LoadoutDatum
  disabled: boolean
}) {
  const { teamCharId } = loadout
  const team = useTeam(teamId)
  const teamChar = useTeamChar(teamCharId)
  const character = useCharacter(teamChar?.key as CharacterKey)
  const teamData = useTeamDataNoContext(teamId, teamCharId)
  const data = teamChar && teamData?.[teamChar.key]?.target
  // The editors are those of the character's own tab, so they need the same
  // contexts here.
  const dataContext: dataContextObj | undefined = useMemo(
    () =>
      data && teamData ? { data, teamData, compareData: undefined } : undefined,
    [data, teamData]
  )
  const teamCharacterContext: TeamCharacterContextObj | undefined = useMemo(
    () =>
      team && teamChar
        ? { teamId, team, teamCharId, teamChar, loadoutDatum: loadout }
        : undefined,
    [teamId, team, teamCharId, teamChar, loadout]
  )
  const characterContext = useMemo(
    () => character && { character },
    [character]
  )
  if (!dataContext || !teamCharacterContext || !characterContext) return null
  return (
    <CharacterContext.Provider value={characterContext}>
      <TeamCharacterContext.Provider value={teamCharacterContext}>
        <DataContext.Provider value={dataContext}>
          <FormulaDataWrapper>
            <Box display="flex" flexDirection="column" gap={1}>
              <OptCharacterCard
                characterKey={teamCharacterContext.teamChar.key}
              />
              <CustomMultiTargetButton
                buttonProps={{ disabled, fullWidth: true }}
              />
              <ArtifactSetConfig disabled={disabled} />
            </Box>
          </FormulaDataWrapper>
        </DataContext.Provider>
      </TeamCharacterContext.Provider>
    </CharacterContext.Provider>
  )
}
