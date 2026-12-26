import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { useBoolState } from '@genshin-optimizer/common/react-util'
import { CardThemed, SqBadge } from '@genshin-optimizer/common/ui'
import { charKeyToLocCharKey } from '@genshin-optimizer/gi/consts'
import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import type { TeamCharacterContextObj } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterContext,
  TeamCharacterContext,
  useCharacter,
  useDatabase,
  useDBMeta,
  useOptConfig,
  useTeam,
  useTeamChar,
} from '@genshin-optimizer/gi/db-ui'
import { getCharStat } from '@genshin-optimizer/gi/stats'
import type { dataContextObj } from '@genshin-optimizer/gi/ui'
import {
  ArtifactLevelSlider,
  CharacterName,
  DataContext,
  DocumentDisplay,
  FormulaDataWrapper,
  useTeamDataNoContext,
  WeaponCardTile,
  WeaponName,
  WeaponSwapModal,
} from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import SwapHorizIcon from '@mui/icons-material/SwapHoriz'
import {
  Box,
  Button,
  ButtonGroup,
  CardContent,
  Divider,
  Grid,
  IconButton,
  Typography,
} from '@mui/material'
import { useContext, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CustomMultiTargetButton } from '../CharacterDisplay/CustomMultiTarget/CustomMultiTargetButton'
import ArtifactSetConfig from '../CharacterDisplay/Tabs/TabOptimize/Components/ArtifactSetConfig'
import BonusStatsCard from '../CharacterDisplay/Tabs/TabOptimize/Components/BonusStatsCard'
import ExcludeArt from '../CharacterDisplay/Tabs/TabOptimize/Components/ExcludeArt'
import MainStatSelectionCard from '../CharacterDisplay/Tabs/TabOptimize/Components/MainStatSelectionCard'
import StatFilterCard from '../CharacterDisplay/Tabs/TabOptimize/Components/StatFilterCard'
import UseEquipped from '../CharacterDisplay/Tabs/TabOptimize/Components/UseEquipped'
import { memberPool } from './inputSummary'

type Props = {
  teamId: string
  loadout: LoadoutDatum
  loadouts: LoadoutDatum[]
  disabled: boolean
  onSelect: (teamCharId: string) => void
  onClose: () => void
}

/**
 * One member's settings, with the editors of the single optimizer, which need
 * the same contexts as on the character's tab.
 */
export default function MemberPanel(props: Props) {
  const { teamId, loadout } = props
  const { teamCharId } = loadout
  const team = useTeam(teamId)
  const teamChar = useTeamChar(teamCharId)!
  const character = useCharacter(teamChar.key)
  const teamData = useTeamDataNoContext(teamId, teamCharId)
  const data = teamData?.[teamChar.key]?.target
  const dataContext: dataContextObj | undefined = useMemo(
    () =>
      data && teamData ? { data, teamData, compareData: undefined } : undefined,
    [data, teamData]
  )
  const teamCharacterContext: TeamCharacterContextObj | undefined = useMemo(
    () => team && { teamId, team, teamCharId, teamChar, loadoutDatum: loadout },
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
            <PanelContent {...props} />
          </FormulaDataWrapper>
        </DataContext.Provider>
      </TeamCharacterContext.Provider>
    </CharacterContext.Provider>
  )
}

function PanelContent({
  teamId,
  loadout,
  loadouts,
  disabled,
  onSelect,
  onClose,
}: Props) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const { teamCharId } = loadout
  const {
    teamChar: { optConfigId },
  } = useContext(TeamCharacterContext)
  const config = useOptConfig(optConfigId)!
  const teamChars = useDataManagerValues(database.teamChars)
  const optConfigs = useDataManagerEntries(database.optConfigs)
  const arts = useDataManagerValues(database.arts)
  const pool = useMemo(
    () => memberPool(database, teamId, teamCharId),
    [database, teamId, teamCharId, team, teamChars, optConfigs, arts]
  )
  const set = (change: Parameters<typeof database.optConfigs.set>[1]) =>
    database.optConfigs.set(optConfigId, change)
  return (
    <CardThemed sx={{ border: 2, borderColor: 'success.main' }}>
      <CardContent
        sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
      >
        <Typography sx={{ fontWeight: 'bold', flexGrow: 1 }}>
          {t('teamOptimizer.member.title')}
        </Typography>
        <ButtonGroup size="small">
          {loadouts.map((other) => {
            const key = database.teamChars.get(other.teamCharId)?.key
            return (
              key && (
                <Button
                  key={other.teamCharId}
                  color={
                    other.teamCharId === teamCharId ? 'success' : 'secondary'
                  }
                  onClick={() => onSelect(other.teamCharId)}
                >
                  <CharacterName characterKey={key} gender={gender} />
                </Button>
              )
            )
          })}
        </ButtonGroup>
        <IconButton title={t('teamOptimizer.member.close')} onClick={onClose}>
          <CloseIcon />
        </IconButton>
      </CardContent>
      <Divider />
      <CardContent>
        <Grid container spacing={1}>
          <Grid
            sx={{
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
            size={{
              xs: 12,
              md: 4,
            }}
          >
            <WeaponSection loadout={loadout} disabled={disabled} />
            <CustomMultiTargetButton
              buttonProps={{ disabled, fullWidth: true }}
            />
            <BonusStatsCard />
          </Grid>
          <Grid
            sx={{
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
            size={{
              xs: 12,
              md: 4,
            }}
          >
            <CardThemed bgt="light">
              <CardContent sx={{ display: 'flex', gap: 1 }}>
                <Typography sx={{ fontWeight: 'bold' }}>
                  {t('teamOptimizer.member.level')}
                </Typography>
                <SqBadge color="info">{pool.level}</SqBadge>
              </CardContent>
              <Divider />
              <ArtifactLevelSlider
                levelLow={config.levelLow}
                levelHigh={config.levelHigh}
                setLow={(levelLow) => set({ levelLow })}
                setHigh={(levelHigh) => set({ levelHigh })}
                setBoth={(levelLow, levelHigh) => set({ levelLow, levelHigh })}
                disabled={disabled}
              />
            </CardThemed>
            <CardThemed bgt="light">
              <CardContent>
                <Typography sx={{ fontWeight: 'bold' }}>
                  {t('teamOptimizer.member.mainStats')}
                </Typography>
              </CardContent>
              <MainStatSelectionCard
                disabled={disabled}
                filteredArtIdMap={pool.filteredArtIdMap}
              />
            </CardThemed>
          </Grid>
          <Grid
            sx={{
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
            size={{
              xs: 12,
              md: 4,
            }}
          >
            <ArtifactSetConfig disabled={disabled} />
            <UseEquipped disabled={disabled} allowListTotal={pool.equipped} />
            <ExcludeArt disabled={disabled} excludedTotal={pool.excluded} />
            <StatFilterCard disabled={disabled} />
          </Grid>
        </Grid>
      </CardContent>
    </CardThemed>
  )
}

/** The loadout's weapon, with the effects that the search counts. */
function WeaponSection({
  loadout,
  disabled,
}: {
  loadout: LoadoutDatum
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const {
    teamChar: { key: characterKey },
  } = useContext(TeamCharacterContext)
  const { teamData } = useContext(DataContext)
  const [show, onShow, onHide] = useBoolState()
  useDataManagerValues(database.weapons)
  useDataManagerValues(database.builds)
  const weapon = database.teams.getLoadoutWeapon(loadout)
  const location = charKeyToLocCharKey(characterKey)
  const document = teamData[characterKey]?.weaponSheet?.document
  const { buildType, buildId } = loadout
  const isBuild = buildType === 'real' && !!buildId
  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', gap: 1 }}>
        <Box sx={{ width: 100, flexShrink: 0 }}>
          <WeaponCardTile weapon={weapon} ownLocation={location} />
        </Box>
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
          }}
        >
          <Typography sx={{ fontWeight: 'bold' }}>
            <WeaponName weaponKey={weapon.key} />
          </Typography>
          {buildType === 'tc' ? (
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
              }}
            >
              {t('teamOptimizer.member.tcWeaponHint')}
            </Typography>
          ) : (
            <>
              <Button
                color="info"
                size="small"
                startIcon={<SwapHorizIcon />}
                disabled={disabled}
                onClick={onShow}
              >
                {t('teamOptimizer.member.changeWeapon')}
              </Button>
              {!isBuild && (
                <Typography
                  variant="caption"
                  sx={{
                    color: 'text.secondary',
                  }}
                >
                  {t('teamOptimizer.member.equippedWeaponHint')}
                </Typography>
              )}
            </>
          )}
        </Box>
      </CardContent>
      <WeaponSwapModal
        weaponId={weapon.id}
        weaponTypeKey={getCharStat(characterKey).weaponType}
        show={show}
        onClose={onHide}
        onChangeId={(weaponId) => {
          if (isBuild) database.builds.set(buildId, { weaponId })
          else database.weapons.set(weaponId, { location })
        }}
      />
      {!!document?.length && (
        <Box
          sx={{
            p: 1,
          }}
        >
          <DocumentDisplay sections={document} />
        </Box>
      )}
    </CardThemed>
  )
}
