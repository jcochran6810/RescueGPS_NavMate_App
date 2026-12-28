import { useMemo } from 'react'
import { peopleOf, useVictims } from '@/store/useVictims'
import type { VictimRow } from '@/lib/victim'

const NOBODY: VictimRow[] = []

/** Everybody being looked for on this incident, first entered first. */
export function usePeople(incidentId: string | null): VictimRow[] {
  const people = useVictims((s) => s.people)
  const pending = useVictims((s) => s.pending)
  const failed = useVictims((s) => s.failed)
  return useMemo(
    () => (incidentId ? peopleOf({ people, pending, failed }, incidentId) : NOBODY),
    [people, pending, failed, incidentId],
  )
}
