import { CardThemed, InfoTooltip } from '@genshin-optimizer/common/ui'
import type { TeamOptimizeSettings } from '@genshin-optimizer/gi/db'
import { CardContent, Divider, Typography } from '@mui/material'
import { useTranslation } from 'react-i18next'
import AssumeFullLevelToggle from '../CharacterDisplay/Tabs/TabOptimize/Components/AssumeFullLevelToggle'

/** The least level that the main stats count as, for the whole team. */
export default function AssumedLevelCard({
  settings,
  onChange,
  disabled,
}: {
  settings: TeamOptimizeSettings
  onChange: (settings: TeamOptimizeSettings) => void
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', justifyContent: 'space-between' }}>
        <Typography sx={{ fontWeight: 'bold' }}>
          {t('teamOptimizer.assumedLevel.title')}
        </Typography>
        <InfoTooltip
          title={
            <Typography>{t('teamOptimizer.assumedLevel.tooltip')}</Typography>
          }
        />
      </CardContent>
      <Divider />
      <CardContent>
        <AssumeFullLevelToggle
          mainStatAssumptionLevel={settings.assumedLevel}
          setmainStatAssumptionLevel={(assumedLevel: number) =>
            onChange({ ...settings, assumedLevel })
          }
          disabled={disabled}
        />
      </CardContent>
    </CardThemed>
  )
}
