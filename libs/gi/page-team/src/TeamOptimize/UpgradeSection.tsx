import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed } from '@genshin-optimizer/common/ui'
import { clamp } from '@genshin-optimizer/common/util'
import type {
  ArtifactSlotKey,
  CharacterKey,
} from '@genshin-optimizer/gi/consts'
import type {
  LoadoutDatum,
  TeamOptimizeSettings,
  UpOptCraftSettings,
} from '@genshin-optimizer/gi/db'
import {
  useDatabase,
  useDBMeta,
  useLoadoutArtifacts,
  useTeam,
} from '@genshin-optimizer/gi/db-ui'
import {
  ArtifactEditor,
  ArtifactSlotToggle,
  CharacterName,
  CharIconSide,
} from '@genshin-optimizer/gi/ui'
import CloseIcon from '@mui/icons-material/Close'
import TrendingUpIcon from '@mui/icons-material/TrendingUp'
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  CardContent,
  LinearProgress,
  Pagination,
  Typography,
} from '@mui/material'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import CraftSettings from '../CharacterDisplay/Tabs/TabUpgradeOpt/CraftSettings'
import { EquipArtifactsButton } from '../CharacterDisplay/Tabs/TabUpgradeOpt/EquipArtifactsButton'
import UpgradeOptChartCard from '../CharacterDisplay/Tabs/TabUpgradeOpt/UpgradeOptChartCard'
import MemberContexts from './MemberContexts'
import TeamTargetSelector from './TeamTargetSelector'
import { searchConfig } from './targets'
import {
  findTeamUpgrades,
  type MemberUpgrades,
  reshapeCandidateCount,
  type TeamUpgrade,
  TeamUpgradeList,
  teamUpgradesKey,
} from './teamUpgrades'

const PER_PAGE = 5
/** A better build that is not worth a notice. */
const LEAST_SHOWN_GAIN = 1e-4

type Run = {
  /** What it was started for. */
  key: string
  /** From 0 to 1. */
  progress: number
  members?: MemberUpgrades[]
  errors: { characterKey: CharacterKey; message: string }[]
}

/** The artifacts that are worth leveling up for the team, and who gets them. */
export default function UpgradeSection({
  teamId,
  settings,
  onSettings,
  disabled,
  hidden,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  onSettings: (settings: TeamOptimizeSettings) => void
  disabled: boolean
  hidden: boolean
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const team = useTeam(teamId)
  const [run, setRun] = useState<Run>()
  const stop = useRef(() => {})
  useEffect(() => () => stop.current(), [])

  // whatever the key is made of
  const teamChars = useDataManagerValues(database.teamChars)
  const optConfigs = useDataManagerEntries(database.optConfigs)
  const builds = useDataManagerValues(database.builds)
  const arts = useDataManagerValues(database.arts)
  const weapons = useDataManagerValues(database.weapons)
  const [config, key] = useMemo(() => {
    const config = searchConfig(database, teamId, settings)
    return [config, teamUpgradesKey(database, teamId, config)]
  }, [
    database,
    teamId,
    settings,
    team,
    teamChars,
    optConfigs,
    builds,
    arts,
    weapons,
  ])
  const reshapeCandidates = useMemo(
    () => (hidden ? 0 : reshapeCandidateCount(database, teamId)),
    [hidden, database, teamId, team, teamChars, optConfigs, builds, arts]
  )
  const craft = useMemo(
    () => database.teams.getUpOptCraft(teamId),
    [database, teamId, team]
  )
  const setCraft = (change: Partial<UpOptCraftSettings>) =>
    onSettings({ ...settings, upOptCraft: { ...craft, ...change } })
  const running = !!run && !run.members
  // of the last search, unless the settings are other ones now
  const calcs = useMemo(
    () => (run?.key === key ? (run.members ?? []).map(({ calc }) => calc) : []),
    [run, key]
  )

  function start() {
    if (!config) return
    stop.current()
    setRun({ key, progress: 0, errors: [] })
    const update = (change: (run: Run) => Partial<Run>) =>
      setRun((run) => run && { ...run, ...change(run) })
    stop.current = findTeamUpgrades(database, teamId, config, {
      onProgress: (progress) => update(() => ({ progress })),
      onDone: (members) => update(() => ({ members })),
      onError: (characterKey, message) =>
        update(({ errors }) => ({
          errors: [...errors, { characterKey, message }],
        })),
    })
  }

  if (hidden) return null
  const loadouts = (team?.loadoutData ?? []).flatMap((loadout) => loadout ?? [])
  return (
    <>
      <Alert severity="info">
        {t('teamOptimizer.upgrades.info')}
        <br />
        {t('teamOptimizer.upgrades.limits')}
      </Alert>
      {loadouts
        .filter(({ buildType }) => buildType === 'tc')
        .map(({ teamCharId }) => (
          <Alert key={teamCharId} severity="warning">
            <CharacterName
              characterKey={database.teamChars.get(teamCharId)!.key}
              gender={gender}
            />
            : {t('teamOptimizer.upgrades.theoretical')}
          </Alert>
        ))}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
          gap: 1,
        }}
      >
        <CraftSettings
          settings={craft}
          onChange={setCraft}
          reshapeCandidateCount={reshapeCandidates}
          calcs={calcs}
          noSets={t('teamOptimizer.upgrades.noSets')}
          disabled={disabled || running}
        />
      </Box>
      <ButtonGroup>
        <TeamTargetSelector
          teamId={teamId}
          target={settings.objective}
          setTarget={(objective) => onSettings({ ...settings, objective })}
          disabled={disabled || running}
        />
        {running ? (
          <Button
            color="error"
            startIcon={<CloseIcon />}
            onClick={() => {
              stop.current()
              setRun(undefined)
            }}
          >
            {t('teamOptimizer.upgrades.stop')}
          </Button>
        ) : (
          <Button
            color="success"
            startIcon={<TrendingUpIcon />}
            disabled={disabled || !config}
            onClick={start}
          >
            {t('teamOptimizer.upgrades.start')}
          </Button>
        )}
      </ButtonGroup>
      {running && (
        <CardThemed bgt="light">
          <LinearProgress variant="determinate" value={100 * run.progress} />
          <CardContent>
            <Typography>
              {t('teamOptimizer.upgrades.progress', {
                percent: Math.floor(100 * run.progress),
              })}
            </Typography>
          </CardContent>
        </CardThemed>
      )}
      {run?.errors.map(({ characterKey, message }) => (
        <Alert key={characterKey} severity="error">
          <CharacterName characterKey={characterKey} gender={gender} />:{' '}
          {t('teamOptimizer.upgrades.failed', { message })}
        </Alert>
      ))}
      {run?.members && (
        <>
          {run.key !== key && (
            <Alert severity="warning">
              {t('teamOptimizer.upgrades.changed')}
            </Alert>
          )}
          <Upgrades teamId={teamId} loadouts={loadouts} members={run.members} />
        </>
      )}
    </>
  )
}

function Upgrades({
  teamId,
  loadouts,
  members,
}: {
  teamId: string
  loadouts: LoadoutDatum[]
  members: MemberUpgrades[]
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const { gender } = useDBMeta()
  const [teamCharIds, setTeamCharIds] = useState<string[]>([])
  const [slotKeys, setSlotKeys] = useState<ArtifactSlotKey[]>([])
  const [page, setPage] = useState(0)
  const [artifactIdToEdit, setArtifactIdToEdit] = useState<string>()
  const list = useMemo(
    () =>
      new TeamUpgradeList(members, (id) => database.arts.get(id)?.slotKey, {
        teamCharIds,
        slotKeys,
      }),
    [database, members, teamCharIds, slotKeys]
  )
  const pages = Math.ceil(list.total / PER_PAGE)
  const shownPage = clamp(page, 0, Math.max(0, pages - 1))
  const shown = useMemo(
    () => list.slice(shownPage * PER_PAGE, (shownPage + 1) * PER_PAGE),
    [list, shownPage]
  )
  // one scale for all charts of the page
  const [objMin, objMax] = useMemo(() => {
    const values = shown.flatMap(({ member: { calc }, ix }) => {
      const { lower, upper } = calc.candidates[ix].result
      return [lower, upper, calc.obj.threshold[0]]
    })
    return [Math.min(...values), Math.max(...values)]
  }, [shown])
  const loadoutOf = (id: string) =>
    loadouts.find(({ teamCharId }) => teamCharId === id)

  const pagination = pages > 1 && (
    <CardThemed bgt="light">
      <CardContent
        sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}
      >
        <Pagination
          sx={{ flexGrow: 1 }}
          count={pages}
          page={shownPage + 1}
          onChange={(_, page) => setPage(page - 1)}
        />
        <Typography sx={{ color: 'text.secondary' }}>
          {t('teamOptimizer.upgrades.showing', {
            from: shownPage * PER_PAGE + 1,
            to: shownPage * PER_PAGE + shown.length,
            total: list.total,
          })}
        </Typography>
      </CardContent>
    </CardThemed>
  )
  return (
    <>
      {members.map(({ teamCharId, characterKey, best, bestGain }) => {
        const loadout = loadoutOf(teamCharId)
        return (
          bestGain >= LEAST_SHOWN_GAIN &&
          loadout && (
            <Alert
              key={teamCharId}
              severity="warning"
              action={
                <MemberContexts teamId={teamId} loadout={loadout}>
                  <EquipArtifactsButton artifactIds={best} />
                </MemberContexts>
              }
            >
              <CharacterName characterKey={characterKey} gender={gender} />:{' '}
              {t('teamOptimizer.upgrades.better', {
                percent: (100 * bestGain).toFixed(2),
              })}
            </Alert>
          )
        )
      })}
      <CardThemed bgt="light">
        <CardContent
          sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, width: '100%' }}
        >
          <ButtonGroup>
            {members.map(({ teamCharId, characterKey }) => {
              const chosen = teamCharIds.includes(teamCharId)
              return (
                <Button
                  key={teamCharId}
                  color={chosen ? 'success' : 'secondary'}
                  startIcon={<CharIconSide characterKey={characterKey} />}
                  onClick={() => {
                    setPage(0)
                    setTeamCharIds(
                      chosen
                        ? teamCharIds.filter((id) => id !== teamCharId)
                        : [...teamCharIds, teamCharId]
                    )
                  }}
                >
                  <CharacterName characterKey={characterKey} gender={gender} />
                </Button>
              )
            })}
          </ButtonGroup>
          <Box sx={{ flexGrow: 1 }}>
            <ArtifactSlotToggle
              value={slotKeys}
              totals={list.slotTotals}
              onChange={(slotKeys) => {
                setPage(0)
                setSlotKeys(slotKeys)
              }}
            />
          </Box>
        </CardContent>
      </CardThemed>
      {pagination}
      <Suspense fallback={false}>
        <ArtifactEditor
          artifactIdToEdit={artifactIdToEdit}
          cancelEdit={() => setArtifactIdToEdit(undefined)}
          allowUpload
        />
      </Suspense>
      {!list.total && (
        <Alert severity="warning">{t('teamOptimizer.upgrades.none')}</Alert>
      )}
      {shown.map((upgrade) => {
        const { member, ix } = upgrade
        const loadout = loadoutOf(member.teamCharId)
        return (
          loadout && (
            <MemberContexts
              key={`${member.teamCharId} ${member.calc.candidates[ix].id}`}
              teamId={teamId}
              loadout={loadout}
            >
              <UpgradeCard
                upgrade={upgrade}
                loadout={loadout}
                objMin={objMin}
                objMax={objMax}
                setArtifactIdToEdit={setArtifactIdToEdit}
              />
            </MemberContexts>
          )
        )
      })}
      {pagination}
    </>
  )
}

/** An upgrade as on the member's own tab, and the member. */
function UpgradeCard({
  upgrade: {
    member: { characterKey, calc },
    ix,
  },
  loadout,
  objMin,
  objMax,
  setArtifactIdToEdit,
}: {
  upgrade: TeamUpgrade
  loadout: LoadoutDatum
  objMin: number
  objMax: number
  setArtifactIdToEdit: (id: string | undefined) => void
}) {
  const { gender } = useDBMeta()
  const equippedArts = useLoadoutArtifacts(loadout)
  return (
    <CardThemed>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1 }}>
        <CharIconSide characterKey={characterKey} sideMargin />
        <Typography variant="h6">
          <CharacterName characterKey={characterKey} gender={gender} />
        </Typography>
      </Box>
      <UpgradeOptChartCard
        upOptCalc={calc}
        ix={ix}
        setArtifactIdToEdit={setArtifactIdToEdit}
        equippedArts={equippedArts}
        thresholds={calc.obj.threshold}
        objMin={objMin}
        objMax={objMax}
      />
    </CardThemed>
  )
}
