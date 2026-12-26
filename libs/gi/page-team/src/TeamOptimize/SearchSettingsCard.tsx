import {
  CardThemed,
  InfoTooltip,
  NumberInputLazy,
} from '@genshin-optimizer/common/ui'
import type {
  TeamOptimizeConstraint,
  TeamOptimizeSettings,
} from '@genshin-optimizer/gi/db'
import DeleteForeverIcon from '@mui/icons-material/DeleteForever'
import {
  Box,
  ButtonGroup,
  CardContent,
  Divider,
  IconButton,
  InputAdornment,
  Typography,
} from '@mui/material'
import { useTranslation } from 'react-i18next'
import TeamTargetSelector from './TeamTargetSelector'

/** Which minima a team must reach, as in the single optimizer. */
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
  const { t } = useTranslation(['page_team', 'page_character_optimize'])
  const selectText = t(
    'page_character_optimize:targetSelector.selectBuildTarget'
  )
  const { constraints } = settings
  const setConstraints = (constraints: TeamOptimizeConstraint[]) =>
    onChange({ ...settings, constraints })
  return (
    <CardThemed bgt="light" sx={{ flexGrow: 1 }}>
      <CardContent sx={{ display: 'flex', justifyContent: 'space-between' }}>
        <Typography sx={{ fontWeight: 'bold' }}>
          {t('teamOptimizer.constraints.title')}
        </Typography>
        <InfoTooltip
          title={
            <Typography>{t('teamOptimizer.constraints.tooltip')}</Typography>
          }
        />
      </CardContent>
      <Divider />
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          '.MuiButtonBase-root': { fontSize: '0.7rem' },
        }}
      >
        {constraints.map((row, index) => (
          <Box
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity besides their position
            key={index}
            sx={{
              display: 'flex',
              gap: 1,
            }}
          >
            <ButtonGroup sx={{ width: '100%' }}>
              <TeamTargetSelector
                teamId={teamId}
                target={row.target}
                defaultText={selectText}
                disabled={disabled}
                setTarget={(target) =>
                  setConstraints(
                    constraints.map((old, i) =>
                      i === index ? { ...old, target } : old
                    )
                  )
                }
              />
            </ButtonGroup>
            <NumberInputLazy
              float
              value={row.minimum ?? 0}
              sx={{ flexBasis: 150, flexGrow: 1, height: '100%' }}
              disabled={disabled}
              onChange={(minimum) =>
                setConstraints(
                  constraints.map((old, i) =>
                    i === index ? { ...old, minimum } : old
                  )
                )
              }
              size="small"
              slotProps={{
                htmlInput: { sx: { textAlign: 'right' } },
                input: {
                  sx: { flex: 1, fontSize: '0.9rem' },
                  endAdornment: (
                    <InputAdornment position="end" sx={{ ml: 0 }}>
                      <IconButton
                        edge="end"
                        disabled={disabled}
                        title={t('teamOptimizer.constraints.remove')}
                        onClick={() =>
                          setConstraints(
                            constraints.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <DeleteForeverIcon sx={{ fontSize: '1.25rem' }} />
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />
          </Box>
        ))}
        <TeamTargetSelector
          teamId={teamId}
          defaultText={selectText}
          disabled={disabled}
          setTarget={(target) =>
            setConstraints([...constraints, { target, minimum: 0 }])
          }
        />
      </Box>
    </CardThemed>
  )
}
