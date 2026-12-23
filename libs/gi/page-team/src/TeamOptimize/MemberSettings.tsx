import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import type { CharacterKey } from '@genshin-optimizer/gi/consts'
import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import type { TeamCharacterContextObj } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterContext,
  TeamCharacterContext,
  useCharacter,
  useDatabase,
  useTeam,
  useTeamChar,
} from '@genshin-optimizer/gi/db-ui'
import type { dataContextObj } from '@genshin-optimizer/gi/ui'
import {
  DataContext,
  FormulaDataWrapper,
  useTeamDataNoContext,
} from '@genshin-optimizer/gi/ui'
import FilterAltIcon from '@mui/icons-material/FilterAlt'
import { Alert, Box, Button, Grid } from '@mui/material'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { CustomMultiTargetButton } from '../CharacterDisplay/CustomMultiTarget/CustomMultiTargetButton'
import ArtifactSetConfig from '../CharacterDisplay/Tabs/TabOptimize/Components/ArtifactSetConfig'
import { OptCharacterCard } from '../CharacterDisplay/Tabs/TabOptimize/Components/OptCharacterCard'
import { type MemberInput, teamInputSummary } from './inputSummary'

/**
 * The members' current builds with the settings of theirs that the team search
 * uses, as in the single optimizer.
 */
export default function MemberSettings({
  teamId,
  disabled,
}: {
  teamId: string
  disabled: boolean
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const optConfigs = useDataManagerEntries(database.optConfigs)
  const arts = useDataManagerValues(database.arts)
  const inputs = useMemo(
    () => teamInputSummary(database, teamId).members,
    [database, teamId, team, teamChars, optConfigs, arts]
  )
  return (
    <Grid container columns={{ xs: 1, sm: 2, lg: 4 }} spacing={1}>
      {(team?.loadoutData ?? []).map((loadout, index) => (
        <Grid item xs={1} key={loadout?.teamCharId ?? index}>
          {loadout && (
            <MemberCard
              teamId={teamId}
              loadout={loadout}
              disabled={disabled}
              input={inputs.find(
                ({ teamCharId }) => teamCharId === loadout.teamCharId
              )}
            />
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
  input,
}: {
  teamId: string
  loadout: LoadoutDatum
  disabled: boolean
  input: MemberInput | undefined
}) {
  const { t } = useTranslation('page_team')
  const navigate = useNavigate()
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
                hideStats
              />
              <CustomMultiTargetButton
                buttonProps={{ disabled, fullWidth: true }}
              />
              <ArtifactSetConfig disabled={disabled} />
              <Button
                color="info"
                startIcon={<FilterAltIcon />}
                disabled={disabled}
                onClick={() =>
                  navigate(
                    `/teams/${teamId}/${teamCharacterContext.teamChar.key}/optimize`
                  )
                }
              >
                {t('teamOptimizer.input.filters', {
                  count: input?.artifacts ?? 0,
                })}
              </Button>
              {input?.ignoredStatMinimums && (
                <Alert severity="warning">
                  {t('teamOptimizer.input.statMinimums')}
                </Alert>
              )}
              {!!input?.belowAssumedLevel && (
                <Alert severity="warning">
                  {t('teamOptimizer.input.assumedLevel', {
                    count: input.belowAssumedLevel,
                  })}
                </Alert>
              )}
            </Box>
          </FormulaDataWrapper>
        </DataContext.Provider>
      </TeamCharacterContext.Provider>
    </CharacterContext.Provider>
  )
}
