import type { TeamOptimizeSettings } from '@genshin-optimizer/gi/db'
import { useDatabase } from '@genshin-optimizer/gi/db-ui'
import {
  exportTeamProblem,
  teamProblemFileName,
} from '@genshin-optimizer/gi/ui'
import DownloadIcon from '@mui/icons-material/Download'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import { IconButton, Menu, MenuItem } from '@mui/material'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { searchConfig } from './targets'

/** Saves the search's input to a file, to repeat it elsewhere. */
export default function ExportProblemMenu({
  teamId,
  settings,
  disabled,
}: {
  teamId: string
  settings: TeamOptimizeSettings
  disabled: boolean
}) {
  const { t } = useTranslation('page_team')
  const database = useDatabase()
  const [menu, setMenu] = useState<HTMLElement | null>(null)

  function exportProblem() {
    setMenu(null)
    const config = searchConfig(database, teamId, settings)
    if (!config) return
    try {
      const problem = exportTeamProblem(
        database,
        teamId,
        config.objective,
        config.constraints,
        config.assumedLevel
      )
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(problem)], { type: 'application/json' })
      )
      const link = document.createElement('a')
      link.href = url
      link.download = teamProblemFileName(problem)
      link.click()
      URL.revokeObjectURL(url)
    } catch (failure) {
      window.alert(failure instanceof Error ? failure.message : failure)
    }
  }

  return (
    <>
      <IconButton
        size="small"
        title={t('teamOptimizer.more')}
        onClick={(e) => setMenu(e.currentTarget)}
      >
        <MoreVertIcon />
      </IconButton>
      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        <MenuItem
          onClick={exportProblem}
          disabled={disabled || !settings.objective}
        >
          <DownloadIcon sx={{ mr: 1 }} />
          {t('teamOptimizer.exportProblem')}
        </MenuItem>
      </Menu>
    </>
  )
}
