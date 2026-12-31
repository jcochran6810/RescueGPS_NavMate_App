import { useEffect } from 'react'
import { useNow } from '@/hooks/useNow'
import { asCompared } from '@/lib/wizard/similar'
import { similarSearch, type ComparedSearch, type SimilarFound } from '@/lib/wizard/similarSearch.js'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useSection } from '@/store/useSection'
import { answeredFor, readsAgain, tellOfSimilar, useSimilar } from '@/store/useSimilar'
import { useStartDraft } from '@/store/useStartDraft'
import { useTeams } from '@/store/useTeams'

/** The search on this phone that could be the same as `mine`, with what was answered about it already. */
export function useSimilarTo(mine: ComparedSearch | null): SimilarFound | null {
  const incidents = useIncidents((s) => s.visible())
  const notTheSame = useSimilar((s) => answeredFor(s, mine?.id ?? null).notTheSame)
  const told = useSimilar((s) => answeredFor(s, mine?.id ?? null).told)
  const now = useNow(10_000).getTime()
  return mine && similarSearch(mine, incidents.map(asCompared), now, { notTheSame, told })
}

/** Further down than this the top of the Incident screen is out of sight. */
const SCROLLED_PAST = 150

/**
 * Hears of a similar search on whatever screen the crew is, and says so there.
 * Mounted once, in `App`.
 *
 * The list of searches is otherwise only read when the app opens and on two
 * screens, so a teammate's was not here when it mattered. This reads the same
 * list, more often (store/useSimilar `readsAgain`). Only for a search this
 * phone said it is on: one that follows its team is not moved from here.
 */
export function useSimilarWatch(): void {
  const me = useAuth((s) => s.user?.id ?? null)
  const starting = useStartDraft((s) => s.showing)
  const teamId = useTeams((s) => s.activeTeamId)
  const incident = useIncidents((s) => s.activeIncident(teamId))
  const startedAt = useIncidents((s) => (incident && s.currentIncidentId === incident.id ? incident.created_at : null))

  useEffect(() => {
    if (!me || !(starting || startedAt)) return
    let turn = 0
    const read = () => {
      if (document.visibilityState !== 'hidden' && readsAgain(starting, startedAt, turn, Date.now())) void useIncidents.getState().load()
      turn++
    }
    if (starting) read()
    const timer = setInterval(read, 20_000)
    return () => clearInterval(timer)
  }, [me, starting, startedAt])

  const found = useSimilarTo(incident && !starting ? asCompared(incident) : null)?.id
  const tab = useSection((s) => s.tab)
  useEffect(() => {
    if (incident && found) tellOfSimilar(incident, tab === 'incident' && window.scrollY < SCROLLED_PAST, Date.now())
  }, [incident, found, tab])
}
