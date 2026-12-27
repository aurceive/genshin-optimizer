import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed } from '@genshin-optimizer/common/ui'
import type { TeamOptimizeSettings } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta, useTeam } from '@genshin-optimizer/gi/db-ui'
import { CharacterName } from '@genshin-optimizer/gi/ui'
import { Alert, Box, Grid, Tab, Tabs, Typography } from '@mui/material'
import { memo, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ArtifactFiltersCardBase from './ArtifactFiltersCard'
import AssumedLevelCard from './AssumedLevelCard'
import ExportProblemMenu from './ExportProblemMenu'
import { teamInputSummary } from './inputSummary'
import MemberSettingsBase from './MemberSettings'
import SearchSection from './SearchSection'
import SearchSettingsCard from './SearchSettingsCard'
import TeamTargetsCardBase from './TeamTargetsCard'
import { emptySettings } from './targets'
import { useTeamSearch } from './teamSearch'
import UpgradeSection from './UpgradeSection'

// These cards calculate whole teams: they must not render again unless their own
// data changes.
const ArtifactFiltersCard = memo(ArtifactFiltersCardBase)
const MemberSettings = memo(MemberSettingsBase)
const TeamTargetsCard = memo(TeamTargetsCardBase)

/**
 * Team optimizer page in the layout of the single optimizer: the members and the
 * search settings on top, controls and progress in the middle, results below.
 */
export default function TeamOptimize({ teamId }: { teamId: string }) {
  return <TeamOptimizePage key={teamId} teamId={teamId} />
}

function TeamOptimizePage({ teamId }: { teamId: string }) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const team = useTeam(teamId)!
  // While this team is searched its settings stay as the search took them.
  const running = useTeamSearch(
    (run) =>
      !!run?.running && run.database === database && run.teamId === teamId
  )
  const [task, setTask] = useState<'builds' | 'upgrades'>('builds')
  const settings = team.teamOptimize ?? emptySettings
  const setSettings = useCallback(
    (teamOptimize: TeamOptimizeSettings) => {
      database.teams.set(teamId, { teamOptimize })
    },
    [database, teamId]
  )

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        p: 1,
      }}
    >
      <Box
        sx={{
          display: 'flex',
          gap: 1,
          alignItems: 'flex-start',
        }}
      >
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
            flexGrow: 1,
          }}
        >
          {t('teamOptimizer.description')}
        </Typography>
        <ExportProblemMenu
          teamId={teamId}
          settings={settings}
          disabled={running}
        />
      </Box>
      <InputNotices teamId={teamId} />
      <MemberSettings teamId={teamId} disabled={running} />
      <Grid container spacing={1}>
        <Grid
          sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
          size={{
            xs: 12,
            md: 6,
          }}
        >
          <AssumedLevelCard
            settings={settings}
            onChange={setSettings}
            disabled={running}
          />
          <ArtifactFiltersCard teamId={teamId} disabled={running} />
          <SearchSettingsCard
            teamId={teamId}
            settings={settings}
            onChange={setSettings}
            disabled={running}
          />
        </Grid>
        <Grid
          size={{
            xs: 12,
            md: 6,
          }}
        >
          <TeamTargetsCard teamId={teamId} disabled={running} />
        </Grid>
      </Grid>
      <CardThemed bgt="light">
        <Tabs
          value={task}
          onChange={(_, task) => setTask(task)}
          variant="fullWidth"
        >
          <Tab value="builds" label={t('teamOptimizer.tasks.builds')} />
          <Tab value="upgrades" label={t('teamOptimizer.tasks.upgrades')} />
        </Tabs>
      </CardThemed>
      {task === 'builds' && (
        <SearchSection
          teamId={teamId}
          settings={settings}
          onSettings={setSettings}
        />
      )}
      {/* stays, so that its results do */}
      <UpgradeSection
        teamId={teamId}
        settings={settings}
        onSettings={setSettings}
        disabled={running}
        hidden={task !== 'upgrades'}
      />
    </Box>
  )
}

/** Says which members have no artifact for some slot. */
function InputNotices({ teamId }: { teamId: string }) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const optConfigs = useDataManagerEntries(database.optConfigs)
  const arts = useDataManagerValues(database.arts)
  const summary = useMemo(
    () => teamInputSummary(database, teamId),
    [database, teamId, team, teamChars, optConfigs, arts]
  )
  const incomplete = summary.filter(({ emptySlots }) => emptySlots.length)
  return (
    <>
      {incomplete.map(({ teamCharId, characterKey }) => (
        <Alert key={teamCharId} severity="error">
          <CharacterName characterKey={characterKey} gender={gender} />:{' '}
          {t('teamOptimizer.input.emptySlot')}
        </Alert>
      ))}
    </>
  )
}
