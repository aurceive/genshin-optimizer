import { useDataManagerValues } from '@genshin-optimizer/common/database-ui'
import { CardThemed, TextFieldLazy } from '@genshin-optimizer/common/ui'
import type {
  TeamOptimizeConstraint,
  TeamOptimizeSettings,
  TeamTargetRef,
} from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import AddIcon from '@mui/icons-material/Add'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import {
  Alert,
  Box,
  Button,
  CardContent,
  Divider,
  IconButton,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import TargetLabel from './TargetLabel'
import { targetKey, teamTargetRefs } from './targets'

/** What the search maximizes and which minimums a team must meet. */
export default function SearchSettingsCard({
  teamId,
  settings,
  onChange,
  disabled,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  onChange: (settings: TeamOptimizeSettings) => void
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const team = useTeam(teamId)
  // The team object does not change when a member's targets are edited.
  const teamChars = useDataManagerValues(database.teamChars)
  const options = useMemo(
    () => teamTargetRefs(database, teamId),
    [database, teamId, team, teamChars]
  )
  const { objective, constraints } = settings
  const setRow = (index: number, row: TeamOptimizeConstraint) =>
    onChange({
      ...settings,
      constraints: constraints.map((old, i) => (i === index ? row : old)),
    })
  return (
    <CardThemed bgt="light" sx={{ height: '100%' }}>
      <CardContent>
        <Typography sx={{ fontWeight: 'bold' }}>
          {t('teamOptimizer.settings')}
        </Typography>
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {!options.length && (
          <Alert severity="info">{t('teamOptimizer.noTargets')}</Alert>
        )}
        <TargetSelect
          label={t('teamOptimizer.objective')}
          options={options}
          value={objective}
          disabled={disabled}
          onChange={(objective) => onChange({ ...settings, objective })}
        />
        {constraints.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides their position
          <Box key={index} display="flex" gap={1} alignItems="center">
            <Box flexGrow={1} minWidth={0}>
              <TargetSelect
                label={t('teamOptimizer.constraint')}
                options={options}
                value={row.target}
                disabled={disabled}
                onChange={(target) => setRow(index, { ...row, target })}
              />
            </Box>
            <TextFieldLazy
              size="small"
              type="number"
              label={t('teamOptimizer.minimum')}
              value={row.minimum === undefined ? '' : String(row.minimum)}
              disabled={disabled}
              sx={{ width: '10em' }}
              onChange={(text) => {
                const minimum = Number(text)
                setRow(index, {
                  ...(row.target && { target: row.target }),
                  ...(text.trim() && Number.isFinite(minimum) && { minimum }),
                })
              }}
            />
            <IconButton
              color="error"
              disabled={disabled}
              title={t('teamOptimizer.removeConstraint')}
              onClick={() =>
                onChange({
                  ...settings,
                  constraints: constraints.filter((_, i) => i !== index),
                })
              }
            >
              <DeleteForeverIcon />
            </IconButton>
          </Box>
        ))}
        <Button
          size="small"
          color="info"
          startIcon={<AddIcon />}
          disabled={disabled || !options.length}
          onClick={() =>
            onChange({ ...settings, constraints: [...constraints, {}] })
          }
        >
          {t('teamOptimizer.addConstraint')}
        </Button>
      </CardContent>
    </CardThemed>
  )
}

function TargetSelect({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string
  options: TeamTargetRef[]
  value: TeamTargetRef | undefined
  disabled: boolean
  onChange: (target: TeamTargetRef) => void
}) {
  const { t } = useTranslation('page_team')
  const selected = value && targetKey(value)
  // The target may have been renamed or deleted since it was chosen.
  const missing = !!value && !options.some((o) => targetKey(o) === selected)
  return (
    <TextField
      select
      fullWidth
      size="small"
      label={label}
      value={!value || missing ? '' : selected}
      disabled={disabled}
      error={missing}
      helperText={missing ? t('teamOptimizer.missingTarget') : undefined}
      onChange={(e) => {
        const target = options.find((o) => targetKey(o) === e.target.value)
        if (target) onChange(target)
      }}
    >
      {options.map((option) => (
        <MenuItem key={targetKey(option)} value={targetKey(option)}>
          <TargetLabel target={option} />
        </MenuItem>
      ))}
    </TextField>
  )
}
