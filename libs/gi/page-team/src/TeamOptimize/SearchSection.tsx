import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { useMediaQueryUp } from '@genshin-optimizer/common/react-util'
import {
  BootstrapTooltip,
  CardThemed,
  DropdownButton,
} from '@genshin-optimizer/common/ui'
import { range, timeString } from '@genshin-optimizer/common/util'
import type { TeamOptimizeSettings } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterName,
  type TeamSearchProgress,
  TeamTargetValueError,
  useNumWorkers,
} from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import NotificationsActiveIcon from '@mui/icons-material/NotificationsActive'
import NotificationsOffIcon from '@mui/icons-material/NotificationsOff'
import TrendingUpIcon from '@mui/icons-material/TrendingUp'
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CardContent,
  Divider,
  IconButton,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import CurveCard, { type TeamCurvePoint } from './CurveCard'
import { formatValue } from './format'
import HistoryChart from './HistoryChart'
import ResultCard from './ResultCard'
import type { TeamSearchRun } from './searchStore'
import { SearchTargetLabel } from './TargetLabel'
import TeamTargetSelector from './TeamTargetSelector'
import { searchConfig, settingsFromConfig } from './targets'
import {
  finishAlert,
  teamSearchStore,
  useFinishAlert,
  useTeamSearch,
} from './teamSearch'

/** Controls and progress of the search, and the best team below them. */
export default function SearchSection({
  teamId,
  settings,
  onSettings,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  onSettings: (settings: TeamOptimizeSettings) => void
}) {
  const { t } = useTranslation(['page_character_optimize', 'page_team'])
  const database = useDatabase()
  const run = useTeamSearch((run) =>
    run?.database === database && run.teamId === teamId ? run : undefined
  )
  const running = !!run?.running
  const otherRunning = useTeamSearch(
    (run) =>
      !!run?.running && (run.database !== database || run.teamId !== teamId)
  )
  const [threads, nativeThreads, setThreads] = useNumWorkers()
  const [selectedId, setSelectedId] = useState('')
  const [chosen, setChosen] = useState<TeamCurvePoint>()
  const notifies = useFinishAlert()
  const isSM = ['xs', 'sm'].includes(useMediaQueryUp())
  // the targets may be gone since they were chosen
  useDataManagerValues(database.teamChars)
  const ready = !!searchConfig(database, teamId, settings)
  const saved = useDataManagerEntries(database.teamOptResults)
    .filter(([, result]) => result.teamId === teamId)
    .sort(([, a], [, b]) => b.timestamp - a.timestamp)
  const [savedId, savedResult] =
    saved.find(([id]) => id === selectedId) ?? saved[0] ?? []

  // A run that has not reported anything yet leaves the saved result in place.
  const live = run && (run.running || run.progress) ? run : undefined
  const progress = live ? live.progress : savedResult
  const config = live ? live.config : savedResult?.config
  const curve = progress?.curve
  // the point may belong to another search
  const point =
    chosen &&
    curve?.points.find(
      ({ assignment, stat }) =>
        stat === chosen.stat &&
        JSON.stringify(assignment) === JSON.stringify(chosen.assignment)
    )

  // Drawing a team takes long, so it must not hold up the rest of the page.
  const best: TeamSearchProgress['best'] = point ?? progress?.best
  const proven = point ? point.proven : progress?.status === 'proven'
  // the search has computed the values, and they still hold
  const current = live && !live.changed ? live.progress?.current : undefined
  const fromPoint = !!point
  const result = useDeferredValue(
    useMemo(
      () => best && config && { best, config, proven, current, fromPoint },
      [best, config, proven, current, fromPoint]
    )
  )

  function start() {
    const config = searchConfig(database, teamId, settings)
    if (!config) return
    setSelectedId('')
    teamSearchStore.start({ database, teamId, config, threads })
  }

  const targetSelector = (
    <TeamTargetSelector
      teamId={teamId}
      target={settings.objective}
      setTarget={(objective) => onSettings({ ...settings, objective })}
      disabled={running}
    />
  )

  return (
    <>
      {isSM && targetSelector}
      <ButtonGroup>
        {!isSM && targetSelector}
        <DropdownButton
          disabled={running || otherRunning || !ready}
          sx={{ borderRadius: '4px 0px 0px 4px' }}
          title={
            <Trans t={t} i18nKey="thread" count={threads}>
              {{ count: threads } as any} Threads
            </Trans>
          }
        >
          <MenuItem>
            <Typography
              variant="caption"
              sx={{
                color: 'info.main',
              }}
            >
              {t('threadDropdownDesc')}
            </Typography>
          </MenuItem>
          <Divider />
          {range(1, nativeThreads)
            .reverse()
            .map((count) => (
              <MenuItem key={count} onClick={() => setThreads(count)}>
                <Trans t={t} i18nKey="thread" count={count}>
                  {{ count } as any} Threads
                </Trans>
              </MenuItem>
            ))}
        </DropdownButton>
        <BootstrapTooltip placement="top" title={t('notifyTooltip')}>
          <Box>
            <Button
              sx={{ borderRadius: 0 }}
              color="warning"
              disabled={!ready}
              onClick={async () => {
                await globalThis.Notification?.requestPermission()
                finishAlert.set(
                  notifies ? undefined : t('page_team:teamOptimizer.finished')
                )
              }}
            >
              {notifies ? (
                <NotificationsActiveIcon />
              ) : (
                <NotificationsOffIcon />
              )}
            </Button>
          </Box>
        </BootstrapTooltip>
        <BootstrapTooltip
          placement="top"
          title={
            running || otherRunning || ready ? (
              ''
            ) : (
              <Typography>
                {settings.objective
                  ? t('page_team:teamOptimizer.missingTarget')
                  : t('selectTargetFirst')}
              </Typography>
            )
          }
        >
          <span>
            {running || otherRunning ? (
              <Button
                color="error"
                startIcon={<CloseIcon />}
                disabled={run?.stopping}
                onClick={() => teamSearchStore.stop()}
                sx={{ borderRadius: '0px 4px 4px 0px' }}
              >
                {otherRunning
                  ? t('page_team:teamOptimizer.stopOther')
                  : t('generateButton.cancel')}
              </Button>
            ) : (
              <Button
                color="success"
                startIcon={<TrendingUpIcon />}
                disabled={!ready}
                onClick={start}
                sx={{ borderRadius: '0px 4px 4px 0px' }}
              >
                {t('generateButton.generateBuilds')}
              </Button>
            )}
          </span>
        </BootstrapTooltip>
      </ButtonGroup>
      {run?.error && (
        <Alert severity="error">
          <SearchError error={run.error} teamId={teamId} />
        </Alert>
      )}
      {run &&
        !running &&
        !run.error &&
        !run.progress?.best &&
        run.progress?.status !== 'proven' && (
          <Alert severity="info">
            {t('page_team:teamOptimizer.stoppedEarly')}
          </Alert>
        )}
      {(running || progress) && (
        <ProgressCard run={live} progress={progress}>
          {!running && !!saved.length && (
            <Box
              sx={{
                display: 'flex',
                gap: 1,
                alignItems: 'center',
              }}
            >
              <TextField
                select
                fullWidth
                size="small"
                label={t('page_team:teamOptimizer.history')}
                value={savedId ?? ''}
                onChange={(e) => {
                  const chosen = saved.find(([id]) => id === e.target.value)
                  if (!chosen) return
                  const [id, { config }] = chosen
                  setSelectedId(id)
                  teamSearchStore.dismiss()
                  // the form shows what the chosen search looked for
                  const form = settingsFromConfig(database, teamId, config)
                  // which has no filters and nothing of the upgrades
                  const { artifactFilters, upOptCraft } = settings
                  if (form)
                    onSettings({
                      ...form,
                      ...(artifactFilters && { artifactFilters }),
                      ...(upOptCraft && { upOptCraft }),
                    })
                }}
              >
                {saved.map(([id, { timestamp, config }]) => (
                  <MenuItem key={id} value={id}>
                    {new Date(timestamp).toLocaleString()} —{' '}
                    <SearchTargetLabel
                      teamId={teamId}
                      target={config.objective}
                    />
                  </MenuItem>
                ))}
              </TextField>
              <IconButton
                color="error"
                title={t('page_team:teamOptimizer.deleteRun')}
                onClick={() => {
                  if (!savedId) return
                  teamSearchStore.dismiss()
                  database.teamOptResults.remove(savedId)
                  setSelectedId('')
                }}
              >
                <DeleteForeverIcon />
              </IconButton>
            </Box>
          )}
        </ProgressCard>
      )}
      <CurveCard
        teamId={teamId}
        settings={settings}
        onSettings={onSettings}
        disabled={running}
        curve={curve}
        config={config}
        current={current}
        selected={point?.stat}
        onSelect={setChosen}
      />
      {result && (
        <ResultCard
          key={result.fromPoint ? result.best.stat : undefined}
          teamId={teamId}
          best={result.best}
          config={result.config}
          proven={result.proven}
          current={result.current}
          fromCurve={
            result.fromPoint
              ? { onClose: () => setChosen(undefined) }
              : undefined
          }
        />
      )}
    </>
  )
}

function SearchError({ error, teamId }: { error: Error; teamId: string }) {
  const { t } = useTranslation('page_team')
  if (!(error instanceof TeamTargetValueError)) return <>{error.message}</>
  return (
    <>
      <SearchTargetLabel teamId={teamId} target={error.target} />:{' '}
      {t('teamOptimizer.noValue')}
    </>
  )
}

function ElapsedTime({ start, end }: TeamSearchRun['time']) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (end !== undefined) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [end])
  return <>{timeString(Math.max(0, (end ?? now) - start))}</>
}

/** What the search is busy with, and how much of just that is done. */
function Stage({
  stage: { stage, member, done, total },
}: {
  stage: NonNullable<TeamSearchProgress['stage']>
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const characterKey = member && database.teamChars.get(member)?.key
  return (
    <Box>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t(`teamOptimizer.stage.${stage}`)}
        {characterKey && (
          <>
            {': '}
            <CharacterName characterKey={characterKey} gender={gender} />
          </>
        )}
        {done !== undefined &&
          !!total &&
          `, ${t('teamOptimizer.stage.count', { done, total })}`}
      </Typography>
      {done !== undefined && !!total && (
        <LinearProgress
          // another count starts anew instead of moving back
          key={`${stage} ${member}`}
          variant="determinate"
          color="secondary"
          value={(100 * done) / total}
        />
      )}
    </Box>
  )
}

function ProgressCard({
  run,
  progress,
  children,
}: {
  run: TeamSearchRun | undefined
  progress:
    | Pick<TeamSearchProgress, 'status' | 'best' | 'limit' | 'curve' | 'stage'>
    | undefined
  children: React.ReactNode
}) {
  const { t } = useTranslation('page_team')
  const running = !!run?.running
  const best = progress?.best?.value.objective
  const limit = progress?.limit
  const curve = progress?.curve
  const status = running
    ? run.stopping
      ? 'stopping'
      : progress
        ? curve
          ? 'plotting'
          : 'searching'
        : 'preparing'
    : run?.error
      ? 'failed'
      : progress?.status === 'proven' && best === undefined
        ? 'noTeam'
        : (progress?.status ?? 'stopped')
  return (
    <CardThemed bgt="light">
      {/* How much is left cannot be known, so there is no percentage. */}
      {running && <LinearProgress />}
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Typography>
          <strong>{t(`teamOptimizer.status.${status}`)}</strong>{' '}
          {run && (
            <>
              {t('teamOptimizer.elapsed')}: <ElapsedTime {...run.time} />
            </>
          )}
        </Typography>
        {running && curve && (
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('teamOptimizer.curve.progress', {
              done: curve.done,
              total: curve.total,
            })}
          </Typography>
        )}
        {running && !curve && !run.stopping && progress?.stage && (
          <Stage stage={progress.stage} />
        )}
        {running && best !== undefined && (
          <Typography>
            {t('teamOptimizer.bestSoFar', { value: formatValue(best) })}
            {!curve && run.improvedAt !== undefined && (
              <>
                {' · '}
                {t('teamOptimizer.sinceImproved')}:{' '}
                <ElapsedTime start={run.improvedAt} />
              </>
            )}
          </Typography>
        )}
        {running && !curve && (
          <HistoryChart start={run.time.start} history={run.history} />
        )}
        {limit !== undefined && (
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('teamOptimizer.limit', { value: formatValue(limit) })}
            {best !== undefined &&
              best > 0 &&
              ` (+${((limit / best - 1) * 100).toFixed(1)}%)`}
          </Typography>
        )}
        {children}
      </CardContent>
    </CardThemed>
  )
}
