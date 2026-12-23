import type { TeamTargetRef } from '@genshin-optimizer/gi/db'
import { useDBMeta } from '@genshin-optimizer/gi/db-ui'
import { CharacterName } from '@genshin-optimizer/gi/ui'
import { useTranslation } from 'react-i18next'

/** A team or member target by name, in the user's language. */
export default function TargetLabel({ target }: { target: TeamTargetRef }) {
  const { t } = useTranslation('page_team')
  const { gender } = useDBMeta()
  if ('teamTarget' in target)
    return (
      <span>
        {t('teamOptimizer.teamTargetLabel')}: {target.teamTarget}
      </span>
    )
  return (
    <span>
      <CharacterName characterKey={target.character} gender={gender} />:{' '}
      {target.target}
    </span>
  )
}
