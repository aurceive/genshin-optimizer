import {
  useDataManagerEntries,
  useDataManagerValues,
} from '@genshin-optimizer/common/database-ui'
import { CardThemed, InfoTooltip, SqBadge } from '@genshin-optimizer/common/ui'
import { charKeyToLocCharKey } from '@genshin-optimizer/gi/consts'
import type { TeamArtifactFilters } from '@genshin-optimizer/gi/db'
import { useDatabase, useTeam } from '@genshin-optimizer/gi/db-ui'
import { ArtifactLevelSlider } from '@genshin-optimizer/gi/ui'
import { Box, CardContent, Divider, Typography } from '@mui/material'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ExcludeArtEditor } from '../CharacterDisplay/Tabs/TabOptimize/Components/ExcludeArt'
import { UseEquippedEditor } from '../CharacterDisplay/Tabs/TabOptimize/Components/UseEquipped'
import { teamFilterTotals } from './inputSummary'
import { emptySettings } from './targets'

/**
 * Which artifacts the search may use for any member. The same settings of the
 * members are of the single optimizer only.
 */
export default function ArtifactFiltersCard({
  teamId,
  disabled,
}: {
  teamId: string
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const team = useTeam(teamId)
  const teamChars = useDataManagerValues(database.teamChars)
  const optConfigs = useDataManagerEntries(database.optConfigs)
  const arts = useDataManagerValues(database.arts)
  const filters = useMemo(
    () => database.teams.getArtifactFilters(teamId),
    [database, teamId, team]
  )
  const totals = useMemo(
    () => teamFilterTotals(database, teamId),
    [database, teamId, team, teamChars, optConfigs, arts]
  )
  const ownLocations = useMemo(
    () =>
      (team?.loadoutData ?? []).flatMap((loadout) => {
        const key = loadout && database.teamChars.get(loadout.teamCharId)?.key
        return key ? [charKeyToLocCharKey(key)] : []
      }),
    [database, team, teamChars]
  )
  const set = useCallback(
    (change: Partial<TeamArtifactFilters>) => {
      database.teams.set(teamId, ({ teamOptimize = emptySettings }) => ({
        teamOptimize: {
          ...teamOptimize,
          artifactFilters: {
            ...database.teams.getArtifactFilters(teamId),
            ...change,
          },
        },
      }))
    },
    [database, teamId]
  )
  const { levelLow, levelHigh, excludedLocations } = filters
  return (
    <CardThemed bgt="light">
      <CardContent sx={{ display: 'flex', justifyContent: 'space-between' }}>
        <Typography sx={{ fontWeight: 'bold' }}>
          {t('teamOptimizer.filters.title')}
        </Typography>
        <InfoTooltip
          title={<Typography>{t('teamOptimizer.filters.tooltip')}</Typography>}
        />
      </CardContent>
      <Divider />
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Typography>{t('teamOptimizer.filters.level')}</Typography>
          <SqBadge color="info">{totals.level}</SqBadge>
        </Box>
        <ArtifactLevelSlider
          levelLow={levelLow}
          levelHigh={levelHigh}
          setLow={(levelLow) => set({ levelLow })}
          setHigh={(levelHigh) => set({ levelHigh })}
          setBoth={(levelLow, levelHigh) => set({ levelLow, levelHigh })}
          disabled={disabled}
        />
        <UseEquippedEditor
          disabled={disabled}
          allowListTotal={totals.equipped}
          excludedLocations={excludedLocations}
          ownLocations={ownLocations}
          onChange={(excludedLocations) => set({ excludedLocations })}
        />
        <ExcludeArtEditor
          disabled={disabled}
          excludedTotal={totals.excluded}
          artExclusion={filters.artExclusion}
          useExcludedArts={filters.useExcludedArts}
          onChange={set}
          texts={{
            tooltip: t('teamOptimizer.filters.excludeTooltip'),
            add: t('teamOptimizer.filters.excludeAdd'),
            select: t('teamOptimizer.filters.excludeSelect'),
          }}
        />
      </CardContent>
    </CardThemed>
  )
}
