import type { TeamTargetRef, TeamTargetSpec } from '@genshin-optimizer/gi/db'
import { useDatabase, useDBMeta } from '@genshin-optimizer/gi/db-ui'
import { CharacterName } from '@genshin-optimizer/gi/ui'
import { useTranslation } from 'react-i18next'
import { targetRef } from './targets'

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

/** A target of a search, by name if the team still has it. */
export function SearchTargetLabel({
  teamId,
  target,
}: {
  teamId: string
  target: TeamTargetSpec
}) {
  const database = useDatabase()
  const ref = targetRef(database, teamId, target)
  if (ref) return <TargetLabel target={ref} />
  return (
    <span>
      {'expression' in target ? target.expression : target.customTarget}
    </span>
  )
}
