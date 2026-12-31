import { useMemo } from 'react'
import { useOnline } from '@/hooks/useOnline'
import { usePeople } from '@/hooks/usePeople'
import type { Incident } from '@/lib/types'
import type { VictimRow } from '@/lib/victim'
import { answersAbout, type SearchAnswers } from '@/store/saveAnswer'
import { entriesOf, useAnswers } from '@/store/useAnswers'

export interface AboutSearch extends SearchAnswers {
  people: VictimRow[]
  /** What is known has reached this phone, so what is missing really is missing. */
  ready: boolean
  /** So has who said it. Out of signal it may not have. */
  whoRead: boolean
}

/** Everything known about a search, not known and not asked, with who said it. */
export function useSearchAnswers(incident: Incident): AboutSearch {
  const people = usePeople(incident.id)
  const byIncident = useAnswers((s) => s.byIncident)
  const pending = useAnswers((s) => s.pending)
  const failed = useAnswers((s) => s.failed)
  const online = useOnline()
  return useMemo(() => {
    const entries = entriesOf({ byIncident, pending, failed }, incident.id)
    const about = answersAbout(incident, people, entries)
    const whoRead = byIncident[incident.id] !== undefined
    return { ...about, people, whoRead, ready: about.read && (whoRead || entries.length > 0 || !online) }
  }, [incident, people, byIncident, pending, failed, online])
}
