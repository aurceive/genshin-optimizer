import type { LoadoutDatum } from '@genshin-optimizer/gi/db'
import type { TeamCharacterContextObj } from '@genshin-optimizer/gi/db-ui'
import {
  CharacterContext,
  TeamCharacterContext,
  useCharacter,
  useTeam,
  useTeamChar,
} from '@genshin-optimizer/gi/db-ui'
import type { dataContextObj } from '@genshin-optimizer/gi/ui'
import { DataContext, useTeamDataNoContext } from '@genshin-optimizer/gi/ui'
import { type ReactNode, useMemo } from 'react'

/** The contexts that a member's own tab has, for components made for it. */
export default function MemberContexts({
  teamId,
  loadout,
  children,
}: {
  teamId: string
  loadout: LoadoutDatum
  children: ReactNode
}) {
  const { teamCharId } = loadout
  const team = useTeam(teamId)
  const teamChar = useTeamChar(teamCharId)!
  const character = useCharacter(teamChar.key)
  const teamData = useTeamDataNoContext(teamId, teamCharId)
  const data = teamData?.[teamChar.key]?.target
  const dataContext: dataContextObj | undefined = useMemo(
    () =>
      data && teamData ? { data, teamData, compareData: undefined } : undefined,
    [data, teamData]
  )
  const teamCharacterContext: TeamCharacterContextObj | undefined = useMemo(
    () => team && { teamId, team, teamCharId, teamChar, loadoutDatum: loadout },
    [teamId, team, teamCharId, teamChar, loadout]
  )
  const characterContext = useMemo(
    () => character && { character },
    [character]
  )
  if (!dataContext || !teamCharacterContext || !characterContext) return null
  return (
    <CharacterContext.Provider value={characterContext}>
      <TeamCharacterContext.Provider value={teamCharacterContext}>
        <DataContext.Provider value={dataContext}>
          {children}
        </DataContext.Provider>
      </TeamCharacterContext.Provider>
    </CharacterContext.Provider>
  )
}
