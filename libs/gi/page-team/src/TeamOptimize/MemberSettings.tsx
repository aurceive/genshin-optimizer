import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed } from '@genshin-optimizer/common/ui'
import { notEmpty } from '@genshin-optimizer/common/util'
import {
  artSlotMainKeys,
  type CharacterKey,
} from '@genshin-optimizer/gi/consts'
import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import {
  useDatabase,
  useOptConfig,
  useTeam,
  useTeamChar,
} from '@genshin-optimizer/gi/db-ui'
import { SlotIcon, StatIcon } from '@genshin-optimizer/gi/svgicons'
import type { dataContextObj } from '@genshin-optimizer/gi/ui'
import {
  ArtifactSetName,
  CharacterCardHeader,
  CharacterCardHeaderContent,
  DataContext,
  useTeamDataNoContext,
  WeaponName,
} from '@genshin-optimizer/gi/ui'
import SettingsIcon from '@mui/icons-material/Settings'
import {
  Box,
  Button,
  CardContent,
  Divider,
  Grid,
  Skeleton,
  Typography,
} from '@mui/material'
import { Fragment, Suspense, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { allowedSets, type MemberInput, teamInputSummary } from './inputSummary'
import MemberPanel from './MemberPanel'

/**
 * The members with the settings the team search uses: a summary each, and one
 * panel to edit them without leaving the page.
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
  const [selected, setSelected] = useState<string>()
  const loadouts = team?.loadoutData ?? []
  const open = loadouts.find((loadout) => loadout?.teamCharId === selected)
  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
      }}
    >
      <Grid container columns={{ xs: 1, sm: 2, lg: 4 }} spacing={1}>
        {loadouts.map((loadout, index) => (
          <Grid key={loadout?.teamCharId ?? index} size={1}>
            {loadout && (
              <MemberSummary
                teamId={teamId}
                loadout={loadout}
                input={inputs.find(
                  ({ teamCharId }) => teamCharId === loadout.teamCharId
                )}
                assumedLevel={team?.teamOptimize?.assumedLevel}
                selected={loadout.teamCharId === selected}
                onConfigure={() =>
                  setSelected(
                    loadout.teamCharId === selected
                      ? undefined
                      : loadout.teamCharId
                  )
                }
              />
            )}
          </Grid>
        ))}
      </Grid>
      {open && (
        // What the panel loads on its first opening must not replace the whole
        // page.
        <Suspense
          fallback={
            <Skeleton variant="rectangular" width="100%" height={600} />
          }
        >
          <MemberPanel
            key={open.teamCharId}
            teamId={teamId}
            loadout={open}
            loadouts={loadouts.filter(notEmpty)}
            disabled={disabled}
            onSelect={setSelected}
            onClose={() => setSelected(undefined)}
          />
        </Suspense>
      )}
    </Box>
  )
}

function MemberSummary({
  teamId,
  loadout,
  input,
  assumedLevel,
  selected,
  onConfigure,
}: {
  teamId: string
  loadout: LoadoutDatum
  input: MemberInput | undefined
  assumedLevel: number | undefined
  selected: boolean
  onConfigure: () => void
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const teamChar = useTeamChar(loadout.teamCharId)!
  const config = useOptConfig(teamChar.optConfigId)
  // the weapon of the loadout may be the character's, a build's or a TC build's
  useDataManagerValues(database.weapons)
  useDataManagerValues(database.builds)
  if (!config) return null
  const weapon = database.teams.getLoadoutWeapon(loadout)
  return (
    <CardThemed
      bgt="light"
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        border: 2,
        borderColor: selected ? 'success.main' : 'transparent',
      }}
    >
      <MemberHeader
        teamId={teamId}
        teamCharId={loadout.teamCharId}
        characterKey={teamChar.key}
      />
      <Divider />
      <CardContent
        sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', gap: 0.5 }}
      >
        <Typography variant="body2">
          <WeaponName weaponKey={weapon.key} /> R{weapon.refinement}
        </Typography>
        {([2, 4] as const).map((pieces) => (
          <Typography variant="body2" key={pieces}>
            {t(`teamOptimizer.member.sets${pieces}`)}:{' '}
            <SetSummary {...allowedSets(config.artSetExclusion, pieces)} />
          </Typography>
        ))}
        <Box
          sx={{
            display: 'flex',
            gap: 1.5,
            flexWrap: 'wrap',
          }}
        >
          {(['sands', 'goblet', 'circlet'] as const).map((slotKey) => (
            <Box
              key={slotKey}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.25,
              }}
            >
              <SlotIcon slotKey={slotKey} iconProps={{ fontSize: 'small' }} />:
              {config.mainStatKeys[slotKey].length ===
              artSlotMainKeys[slotKey].length ? (
                <Typography variant="body2">
                  {t('teamOptimizer.member.any')}
                </Typography>
              ) : (
                config.mainStatKeys[slotKey].map((statKey) => (
                  <StatIcon
                    key={statKey}
                    statKey={statKey}
                    iconProps={{ fontSize: 'small' }}
                  />
                ))
              )}
            </Box>
          ))}
        </Box>
        <Typography variant="body2">
          {t('teamOptimizer.member.level')}:{' '}
          {config.levelLow === config.levelHigh
            ? config.levelLow
            : `${config.levelLow}–${config.levelHigh}`}
        </Typography>
        <Typography variant="body2">
          {t('teamOptimizer.member.multiTargets', {
            count: teamChar.customMultiTargets.length,
          })}
        </Typography>
        {!!input?.statMinimums && (
          <Typography variant="body2">
            {t('teamOptimizer.input.statMinimums', {
              count: input.statMinimums,
            })}
          </Typography>
        )}
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('teamOptimizer.input.pool', { count: input?.artifacts ?? 0 })}
        </Typography>
        {!!assumedLevel && (
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('teamOptimizer.assumedLevel.raised', {
              level: assumedLevel,
              artifacts: input?.belowAssumedLevel ?? 0,
            })}
          </Typography>
        )}
      </CardContent>
      <Button
        fullWidth
        color={selected ? 'success' : 'info'}
        startIcon={<SettingsIcon />}
        onClick={onConfigure}
        sx={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
      >
        {t('teamOptimizer.member.configure')}
      </Button>
    </CardThemed>
  )
}

/** The character's picture, level, constellation and talents. */
function MemberHeader({
  teamId,
  teamCharId,
  characterKey,
}: {
  teamId: string
  teamCharId: string
  characterKey: CharacterKey
}) {
  const teamData = useTeamDataNoContext(teamId, teamCharId)
  const data = teamData?.[characterKey]?.target
  const dataContext: dataContextObj | undefined = useMemo(
    () =>
      data && teamData ? { data, teamData, compareData: undefined } : undefined,
    [data, teamData]
  )
  const placeholder = (
    <Skeleton variant="rectangular" width="100%" height={180} />
  )
  if (!dataContext) return placeholder
  return (
    <Suspense fallback={placeholder}>
      <DataContext.Provider value={dataContext}>
        <CharacterCardHeader characterKey={characterKey}>
          <CharacterCardHeaderContent characterKey={characterKey} />
        </CharacterCardHeader>
      </DataContext.Provider>
    </Suspense>
  )
}

/** Which sets are allowed: named if few, counted if many. */
function SetSummary({
  allowed,
  total,
}: ReturnType<typeof allowedSets>): JSX.Element {
  const { t } = useTranslation('page_team')
  if (allowed.length === total) return <>{t('teamOptimizer.member.any')}</>
  if (!allowed.length) return <>{t('teamOptimizer.member.none')}</>
  if (allowed.length > 2)
    return (
      <>
        {t('teamOptimizer.member.setsOfTotal', {
          allowed: allowed.length,
          total,
        })}
      </>
    )
  return (
    <>
      {allowed.map((setKey, i) => (
        <Fragment key={setKey}>
          {i > 0 && ', '}
          <ArtifactSetName setKey={setKey} />
        </Fragment>
      ))}
    </>
  )
}
