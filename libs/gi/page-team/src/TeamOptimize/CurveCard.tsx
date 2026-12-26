import { useDataManagerValues } from '@genshin-optimizer/common/database-ui'
import { CardThemed, InfoTooltip } from '@genshin-optimizer/common/ui'
import type {
  TeamOptimizeSettings,
  TeamOptResult,
  TeamTargetSpec,
} from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import {
  evaluateCurrentTeamTarget,
  type TeamSearchProgress,
} from '@genshin-optimizer/gi/ui'
import ReplayIcon from '@mui/icons-material/Replay'
import TableRowsIcon from '@mui/icons-material/TableRows'
import {
  Box,
  Button,
  CardContent,
  Collapse,
  Divider,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
  useTheme,
} from '@mui/material'
import { memo, type ReactNode, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatValue } from './format'
import { SearchTargetLabel } from './TargetLabel'
import TeamTargetSelector from './TeamTargetSelector'
import type { TeamSearchConfig } from './targets'

export type TeamCurve = NonNullable<TeamOptResult['curve']>
export type TeamCurvePoint = TeamCurve['points'][number]

/** What to plot the objective against, and the chart of the shown search. */
export default function CurveCard({
  teamId,
  settings,
  onSettings,
  disabled,
  curve,
  config,
  current,
  selected,
  onSelect,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  onSettings: (settings: TeamOptimizeSettings) => void
  disabled: boolean
  curve: TeamCurve | undefined
  config: TeamSearchConfig | undefined
  /** The values of the team as it is now, if the search has them. */
  current: TeamSearchProgress['current']
  /** The stat of the point whose team is shown below. */
  selected: number | undefined
  onSelect: (point: TeamCurvePoint) => void
}) {
  const { t } = useTranslation('page_team')
  const [showTable, setShowTable] = useState(false)
  const { plot, ...withoutPlot } = settings
  return (
    <CardThemed bgt="light">
      <CardContent>
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <Typography>{t('teamOptimizer.curve.title')}</Typography>
          <TeamTargetSelector
            teamId={teamId}
            target={plot}
            setTarget={(plot) => onSettings({ ...settings, plot })}
            defaultText={t('teamOptimizer.curve.select')}
            disabled={disabled}
            buttonProps={{ sx: {} }}
          />
          <Button
            color="secondary"
            size="small"
            title={t('teamOptimizer.curve.reset')}
            disabled={!plot || disabled}
            onClick={() => onSettings(withoutPlot)}
          >
            <ReplayIcon />
          </Button>
          <InfoTooltip
            title={<Typography>{t('teamOptimizer.curve.tooltip')}</Typography>}
          />
          <Box
            sx={{
              flexGrow: 1,
            }}
          />
          {!!curve?.points.length && (
            <Button
              color="info"
              size="small"
              startIcon={<TableRowsIcon />}
              onClick={() => setShowTable(!showTable)}
            >
              {t('teamOptimizer.curve.table')}
            </Button>
          )}
        </Box>
      </CardContent>
      {!!curve?.points.length && config?.plot && (
        <>
          <Divider />
          <CardContent>
            <CurveNotes curve={curve} running={disabled} />
            <CurveChart
              teamId={teamId}
              curve={curve}
              objective={config.objective}
              plot={config.plot}
              assumedLevel={config.assumedLevel}
              known={current}
              selected={selected}
              onSelect={onSelect}
            />
            <Collapse in={showTable} unmountOnExit>
              <CurveTable
                teamId={teamId}
                curve={curve}
                objective={config.objective}
                plot={config.plot}
                selected={selected}
                onSelect={onSelect}
              />
            </Collapse>
          </CardContent>
        </>
      )}
    </CardThemed>
  )
}

/** What the chart does not prove. */
function CurveNotes({
  curve: { points, done, total, maximumProven },
  running,
}: {
  curve: TeamCurve
  running: boolean
}) {
  const { t } = useTranslation('page_team')
  const notes: ReactNode[] = []
  if (!running && done < total)
    notes.push(t('teamOptimizer.curve.incomplete', { done, total }))
  if (points.some(({ proven }) => !proven))
    notes.push(t('teamOptimizer.curve.unproven'))
  if (done === total && !maximumProven)
    notes.push(t('teamOptimizer.curve.maximumUnproven'))
  if (done === total && points.length === 1)
    notes.push(t('teamOptimizer.curve.single'))
  return (
    <>
      <Typography
        variant="body2"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('teamOptimizer.curve.hint')}
      </Typography>
      {notes.map((note, i) => (
        <Typography
          // biome-ignore lint/suspicious/noArrayIndexKey: plain texts
          key={i}
          variant="body2"
          sx={{
            color: 'warning.main',
          }}
        >
          {note}
        </Typography>
      ))}
    </>
  )
}

type PlotProps = {
  teamId: string
  curve: TeamCurve
  objective: TeamTargetSpec
  plot: TeamTargetSpec
  selected: number | undefined
  onSelect: (point: TeamCurvePoint) => void
}

type Datum = { x: number; y: number; point?: TeamCurvePoint }

/** Every progress event is a new object, but the points rarely change. */
const CurveChart = memo(
  CurveChartBase,
  (before, after) =>
    before.curve.points.length === after.curve.points.length &&
    JSON.stringify(before) === JSON.stringify(after)
)

function CurveChartBase({
  teamId,
  curve,
  objective,
  plot,
  assumedLevel,
  known,
  selected,
  onSelect,
}: PlotProps & {
  assumedLevel: number | undefined
  known: TeamSearchProgress['current']
}) {
  const { t } = useTranslation('page_team')
  const { palette } = useTheme()
  const names = {
    x: <SearchTargetLabel teamId={teamId} target={plot} />,
    y: <SearchTargetLabel teamId={teamId} target={objective} />,
  }
  const current = useCurrentTeam(teamId, objective, plot, assumedLevel, known)
  const text = palette.text.primary
  const data = curve.points.map(
    (point): Datum => ({ x: point.stat, y: point.value.objective, point })
  )

  function dot({ cx, cy, payload }: { cx?: number; cy?: number } & DotData) {
    const { point } = payload
    if (cx === undefined || cy === undefined || !point) return <g />
    const isSelected = point.stat === selected
    return (
      <g>
        {/* easier to hit than the dot itself */}
        <circle cx={cx} cy={cy} r={14} fill="transparent" />
        <circle
          cx={cx}
          cy={cy}
          r={isSelected ? 8 : 5}
          fill={point.proven ? CURVE_COLOR : palette.background.paper}
          stroke={isSelected ? text : CURVE_COLOR}
          strokeWidth={2}
        />
      </g>
    )
  }

  return (
    <>
      {/* above the axis rather than along it, so that long names fit */}
      <Typography variant="body2">{names.y}</Typography>
      <ResponsiveContainer width="100%" height={400}>
        <ComposedChart margin={{ top: 10, right: 30, bottom: 0, left: 10 }}>
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis
            dataKey="x"
            type="number"
            domain={['auto', 'auto']}
            tick={{ fill: text }}
            tickFormatter={formatValue}
          />
          <YAxis
            dataKey="y"
            type="number"
            domain={['auto', 'auto']}
            tick={{ fill: text }}
            tickFormatter={formatValue}
            width={80}
          />
          <Tooltip
            cursor={false}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const datum = payload?.[0]?.payload as Datum | undefined
              if (!active || !datum) return null
              return (
                <CardThemed sx={{ p: 1 }}>
                  {!datum.point && (
                    <Typography variant="body2">
                      {t('teamOptimizer.curve.current')}
                    </Typography>
                  )}
                  <Typography variant="body2">
                    {names.y}: <strong>{formatValue(datum.y)}</strong>
                  </Typography>
                  <Typography variant="body2">
                    {names.x}: <strong>{formatValue(datum.x)}</strong>
                  </Typography>
                </CardThemed>
              )
            }}
          />
          <Line
            data={data}
            dataKey="y"
            // a team with more of the stat also serves for less of it
            type="stepBefore"
            stroke={CURVE_COLOR}
            strokeWidth={2}
            isAnimationActive={false}
            dot={false}
            activeDot={false}
            tooltipType="none"
          />
          <Scatter
            data={data}
            isAnimationActive={false}
            shape={dot}
            cursor="pointer"
            onClick={({ payload }: DotData) =>
              payload.point && onSelect(payload.point)
            }
          />
          {current && (
            <Scatter
              data={[current]}
              isAnimationActive={false}
              shape="diamond"
              fill={CURRENT_COLOR}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      <Typography
        variant="body2"
        sx={{
          textAlign: 'right',
        }}
      >
        {names.x}
      </Typography>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'center',
          gap: 2,
          flexWrap: 'wrap',
        }}
      >
        <LegendItem
          icon={<circle cx={7} cy={7} r={5} fill={CURVE_COLOR} />}
          text={t('teamOptimizer.curve.best')}
        />
        {curve.points.some(({ proven }) => !proven) && (
          <LegendItem
            icon={
              <circle
                cx={7}
                cy={7}
                r={5}
                fill="none"
                stroke={CURVE_COLOR}
                strokeWidth={2}
              />
            }
            text={t('teamOptimizer.result.notProven')}
          />
        )}
        {current && (
          <LegendItem
            icon={<path d="M7 0L14 7L7 14L0 7Z" fill={CURRENT_COLOR} />}
            text={t('teamOptimizer.curve.current')}
          />
        )}
      </Box>
    </>
  )
}

type DotData = { payload: Datum }

// the colors of the single optimizer's chart
const CURVE_COLOR = '#8884d8'
const CURRENT_COLOR = '#46a046'

function LegendItem({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <Box
      sx={{
        display: 'flex',
        gap: 0.5,
        alignItems: 'center',
      }}
    >
      <svg width={14} height={14} aria-hidden>
        {icon}
      </svg>
      <Typography variant="body2">{text}</Typography>
    </Box>
  )
}

/** Where the team is with its builds as they are now. */
function useCurrentTeam(
  teamId: string,
  objective: TeamTargetSpec,
  plot: TeamTargetSpec,
  assumedLevel: number | undefined,
  known: TeamSearchProgress['current']
): Datum | undefined {
  const database = useDatabase()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const arts = useDataManagerValues(database.arts)
  const weapons = useDataManagerValues(database.weapons)
  const builds = useDataManagerValues(database.builds)
  return useMemo(() => {
    if (known === null) return undefined
    if (known?.stat !== undefined) return { x: known.stat, y: known.objective }
    const value = (spec: TeamTargetSpec) =>
      evaluateCurrentTeamTarget(database, teamId, spec, undefined, assumedLevel)
    try {
      const [x, y] = [value(plot), value(objective)]
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
    } catch {
      // a target is gone, or a member has no complete build
      return undefined
    }
  }, [
    database,
    teamId,
    objective,
    plot,
    assumedLevel,
    known,
    team,
    teamChars,
    arts,
    weapons,
    builds,
  ])
}

function CurveTable({
  teamId,
  curve,
  objective,
  plot,
  selected,
  onSelect,
}: PlotProps) {
  const { t } = useTranslation('page_team')
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell>
            <SearchTargetLabel teamId={teamId} target={plot} />
          </TableCell>
          <TableCell>
            <SearchTargetLabel teamId={teamId} target={objective} />
          </TableCell>
          <TableCell />
        </TableRow>
      </TableHead>
      <TableBody>
        {curve.points.map((point) => (
          <TableRow key={point.stat} selected={point.stat === selected}>
            <TableCell>{formatValue(point.stat)}</TableCell>
            <TableCell>
              {formatValue(point.value.objective)}
              {!point.proven && ` (${t('teamOptimizer.result.notProven')})`}
            </TableCell>
            <TableCell align="right">
              <Button
                size="small"
                color="info"
                disabled={point.stat === selected}
                onClick={() => onSelect(point)}
              >
                {t('teamOptimizer.curve.show')}
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
