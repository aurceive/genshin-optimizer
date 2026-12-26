import { Box, Typography, useTheme } from '@mui/material'
import { memo, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts'
import { formatValue } from './format'
import type { SearchMoment } from './searchStore'

const NOW_EVERY_MS = 2000

/** The best team so far and the limit of all teams, until they meet. */
export default memo(function HistoryChart({
  start,
  history,
}: {
  start: number
  history: readonly SearchMoment[]
}) {
  const { t } = useTranslation('page_team')
  const { palette } = useTheme()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), NOW_EVERY_MS)
    return () => clearInterval(timer)
  }, [])
  const last = history.at(-1)
  if (!last) return null
  const data = [...history, { ...last, time: Math.max(now, last.time) }].map(
    ({ time, ...values }) => ({ ...values, time: time - start })
  )
  const lines = [
    {
      key: 'best',
      color: palette.success.main,
      shown: last.best !== undefined,
    },
    {
      key: 'limit',
      color: palette.warning.main,
      shown: last.limit !== undefined,
    },
  ].filter(({ shown }) => shown)
  const text = palette.text.primary
  return (
    <Box>
      <ResponsiveContainer width="100%" height={180}>
        <LineChart
          data={data}
          margin={{ top: 10, right: 30, bottom: 0, left: 10 }}
        >
          <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
          <XAxis
            dataKey="time"
            type="number"
            domain={[0, 'dataMax']}
            tick={{ fill: text }}
            tickFormatter={clock}
          />
          <YAxis
            type="number"
            domain={['auto', 'auto']}
            tick={{ fill: text }}
            tickFormatter={formatValue}
            width={90}
          />
          {lines.map(({ key, color }) => (
            <Line
              key={key}
              dataKey={key}
              type="stepAfter"
              stroke={color}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2 }}>
        {lines.map(({ key, color }) => (
          <Typography key={key} variant="body2" sx={{ color }}>
            {t(`teamOptimizer.history${key === 'best' ? 'Best' : 'Limit'}`)}
          </Typography>
        ))}
        {last.limit === undefined && (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            {t('teamOptimizer.historyNoLimit')}
          </Typography>
        )}
      </Box>
    </Box>
  )
})

/** Minutes and seconds. */
function clock(ms: number) {
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
