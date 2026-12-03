import { allArtifactSlotKeys } from '@genshin-optimizer/gi/consts'
import type { TeamOptimizerCheckpoint } from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import type { TeamOptimizerEvent } from '@genshin-optimizer/gi/ui'
import {
  ArtifactCardNano,
  runPersistedTeamOptimizerExperiment,
} from '@genshin-optimizer/gi/ui'
import {
  Alert,
  Box,
  Button,
  Grid,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

type Target = { teamCharId: string; customTarget: string }

export default function ExperimentalTeamOptimizer({
  teamId,
}: {
  teamId: string
}) {
  const database = useDatabase()
  const team = useTeam(teamId)
  const { t } = useTranslation('page_team')
  const targets = (team?.loadoutData ?? [])
    .flatMap((loadout) => {
      const member = loadout && database.teamChars.get(loadout.teamCharId)
      if (!member || !loadout) return []
      return member.customMultiTargets.map(({ name }) => {
        const target = { teamCharId: loadout.teamCharId, customTarget: name }
        return {
          target,
          value: JSON.stringify(target),
          label: `${member.key}: ${name}`,
        }
      })
    })
    .filter(
      (item, index, items) =>
        items.findIndex((other) => other.value === item.value) === index
    )
  const [objective, setObjective] = useState('')
  const [constraint, setConstraint] = useState('')
  const [minimum, setMinimum] = useState('')
  const [budget, setBudget] = useState('25000')
  const [event, setEvent] = useState<
    (TeamOptimizerEvent & { runId: string }) | undefined
  >()
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const abort = useRef<AbortController | undefined>(undefined)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abort.current?.abort()
    }
  }, [])
  const saved = database.teamOptimizerCheckpoints.entries
    .filter(
      (entry): entry is [string, TeamOptimizerCheckpoint] =>
        entry[1].teamId === teamId && entry[1].version === 1
    )
    .sort((a, b) => b[1].timestamp - a[1].timestamp)[0]
  const latest = event
    ? {
        assignment: event.assignment,
        score: event.evaluation.objective,
        constraints: event.evaluation.constraints,
        status: event.reason ?? 'running',
        counts: event.counts,
      }
    : saved
      ? {
          assignment: saved[1].bestAssignment,
          score: saved[1].objective,
          constraints: saved[1].constraintValues,
          status: saved[1].status,
          counts: saved[1].counts,
        }
      : undefined

  async function run(restart: boolean) {
    const savedRun = restart ? saved?.[1] : undefined
    const selectedObjective = targets.find((item) => item.value === objective)
    const selectedConstraint = targets.find((item) => item.value === constraint)
    const min = Number(minimum)
    const maxCandidates = Number(budget)
    if (
      !savedRun &&
      (!selectedObjective ||
        (constraint &&
          (!selectedConstraint || !minimum.trim() || !Number.isFinite(min))) ||
        !Number.isSafeInteger(maxCandidates) ||
        maxCandidates <= 0)
    ) {
      setError(t('teamOptimizer.invalidSettings'))
      return
    }
    const runObjective: Target = savedRun
      ? savedRun.config.objective
      : selectedObjective!.target
    const constraints = savedRun
      ? savedRun.config.constraints
      : selectedConstraint
        ? [{ target: selectedConstraint.target, minimum: min }]
        : []
    const controller = new AbortController()
    abort.current = controller
    setRunning(true)
    setError('')
    setEvent(undefined)
    try {
      for await (const update of runPersistedTeamOptimizerExperiment(
        database,
        teamId,
        runObjective,
        constraints,
        {
          maxCandidates:
            savedRun?.config.options.maxCandidates ?? maxCandidates,
          progressEvery: savedRun?.config.options.progressEvery ?? 1000,
          includePairs: savedRun?.config.options.includePairs ?? true,
          ...(savedRun && {
            initial: savedRun.bestAssignment,
            expectedFingerprint: savedRun.inputFingerprint,
          }),
          signal: controller.signal,
        }
      )) {
        if (mounted.current) setEvent(update)
      }
    } catch (failure) {
      if (mounted.current)
        setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (mounted.current) setRunning(false)
      abort.current = undefined
    }
  }

  return (
    <Box display="flex" flexDirection="column" gap={1} p={1}>
      <Typography variant="h6">{t('teamOptimizer.title')}</Typography>
      <Alert severity="warning">{t('teamOptimizer.notice')}</Alert>
      <TextField
        select
        label={t('teamOptimizer.objective')}
        value={objective}
        onChange={(e) => setObjective(e.target.value)}
        disabled={running}
      >
        <MenuItem value="" disabled>
          {t('teamOptimizer.selectObjective')}
        </MenuItem>
        {targets.map(({ value, label }) => (
          <MenuItem key={value} value={value}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        label={t('teamOptimizer.constraint')}
        value={constraint}
        onChange={(e) => setConstraint(e.target.value)}
        disabled={running}
      >
        <MenuItem value="">{t('teamOptimizer.none')}</MenuItem>
        {targets.map(({ value, label }) => (
          <MenuItem key={value} value={value}>
            {label}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        label={t('teamOptimizer.minimum')}
        value={minimum}
        onChange={(e) => setMinimum(e.target.value)}
        disabled={running || !constraint}
        type="number"
      />
      <TextField
        label={t('teamOptimizer.budget')}
        value={budget}
        onChange={(e) => setBudget(e.target.value)}
        disabled={running}
        type="number"
      />
      <Box display="flex" gap={1}>
        <Button disabled={running} onClick={() => void run(false)}>
          {t('teamOptimizer.start')}
        </Button>
        <Button disabled={running || !saved} onClick={() => void run(true)}>
          {t('teamOptimizer.restart')}
        </Button>
        <Button disabled={!running} onClick={() => abort.current?.abort()}>
          {t('teamOptimizer.stop')}
        </Button>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {!!database.teamOptimizerCheckpoints.invalidStorageEntries.length && (
        <Alert severity="error">{t('teamOptimizer.invalidSavedRuns')}</Alert>
      )}
      {!event && saved?.[1].status === 'failed' && (
        <Alert severity="error">{saved[1].failureMessage}</Alert>
      )}
      {latest && (
        <>
          <Alert severity="info">{t('teamOptimizer.snapshotNotice')}</Alert>
          {Object.values(latest.assignment)
            .flat()
            .some((id) => !database.arts.get(id)) && (
            <Alert severity="error">
              {t('teamOptimizer.missingArtifacts')}
            </Alert>
          )}
          <Typography>
            {t('teamOptimizer.score')}: {String(latest.score)}
          </Typography>
          <Typography>
            {t('teamOptimizer.constraintValues')}:{' '}
            {latest.constraints.join(', ')}
          </Typography>
          <Typography>
            {t('teamOptimizer.status')}:{' '}
            {t(`teamOptimizer.statuses.${latest.status}`)};{' '}
            {t('teamOptimizer.candidates')}: {latest.counts.generated}
          </Typography>
          <Typography>
            {t('teamOptimizer.verified')}: {latest.counts.verified};{' '}
            {t('teamOptimizer.infeasible')}: {latest.counts.infeasible}
          </Typography>
          {Object.entries(latest.assignment).map(([id, artifacts]) => (
            <Box key={id}>
              <Typography>{database.teamChars.get(id)?.key ?? id}</Typography>
              <Grid container spacing={1}>
                {allArtifactSlotKeys.map((slot, index) => (
                  <Grid item xs={2.4} key={slot}>
                    <ArtifactCardNano
                      artifactId={artifacts[index]}
                      slotKey={slot}
                      showLocation
                    />
                  </Grid>
                ))}
              </Grid>
            </Box>
          ))}
        </>
      )}
    </Box>
  )
}
