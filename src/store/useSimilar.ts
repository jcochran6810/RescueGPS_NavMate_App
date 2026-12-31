import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import type { Incident } from '@/lib/types'
import { asCompared, everySimilar, similarTo } from '@/lib/wizard/similar'
import { AFTER_START_MIN, similarLine } from '@/lib/wizard/similarSearch.js'
import { useAlerts } from '@/store/useAlerts'
import { goToTop } from '@/store/useSection'
import { useIncidents } from '@/store/useIncidents'
import { useStartDraft } from '@/store/useStartDraft'
import { toast } from '@/store/useToast'

/**
 * What the crew said about a similar search (lib/wizard/similar), by the
 * search it was compared with. A search has its id from the first press on the
 * start screen, so what was answered there still holds once it runs.
 */
interface SimilarState {
  /** "This is another one": not said again for those two, whichever of them the crew is on. */
  notTheSame: Record<string, string[]>
  /** Said once on an open search: it stays until it is answered. */
  told: Record<string, string[]>
  answerAnother: (mine: string, other: string) => void
  tell: (mine: string, others: string[]) => void
}

/** Searches remembered. A crew is on one or two. */
const KEPT = 20
const NONE: string[] = []

function add(all: Record<string, string[]>, mine: string, ids: string[]): Record<string, string[]> {
  const { [mine]: had = NONE, ...rest } = all
  return Object.fromEntries([...Object.entries(rest), [mine, [...new Set([...had, ...ids])]]].slice(-KEPT))
}

export const useSimilar = create<SimilarState>()(
  persist(
    (set, get) => ({
      notTheSame: {},
      told: {},
      answerAnother: (mine, other) => set({ notTheSame: add(add(get().notTheSame, other, [mine]), mine, [other]) }),
      tell: (mine, others) => {
        const had = get().told[mine] ?? NONE
        if (others.some((id) => !had.includes(id))) set({ told: add(get().told, mine, others) })
      },
    }),
    {
      name: 'navmate.similar.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ notTheSame: s.notTheSame, told: s.told }),
    },
  ),
)

export const answeredFor = (s: Pick<SimilarState, 'notTheSame' | 'told'>, mine: string | null) => ({
  notTheSame: (mine && s.notTheSame[mine]) || NONE,
  told: (mine && s.told[mine]) || NONE,
})

/**
 * Is the list of searches read again now? Asked every 20 s (`turn` counts).
 * Yes each time while somebody answers the start screen and for 5 minutes
 * after Start, and once a minute after that: the crew that started first has
 * to hear of a later one too. `startedAt`: of the search this phone said it is
 * on; null: none.
 */
export function readsAgain(starting: boolean, startedAt: string | null, turn: number, nowMs: number): boolean {
  if (starting) return true
  if (startedAt === null) return false
  return nowMs - Date.parse(startedAt) < AFTER_START_MIN * 60_000 || turn % 3 === 0
}

/**
 * Remembers what an open search is told, so that it stays until it is
 * answered. `seen`: the line itself is on the screen (components/SimilarLine);
 * on any other screen it comes as news.
 */
export function tellOfSimilar(incident: Incident, seen: boolean, nowMs: number): void {
  const mine = asCompared(incident)
  const others = useIncidents.getState().visible().map(asCompared)
  const answered = answeredFor(useSimilar.getState(), incident.id)
  const found = similarTo(mine, others, nowMs, answered)
  if (!found) return
  useSimilar.getState().tell(incident.id, everySimilar(mine, others, nowMs, answered))
  if (seen) return
  useAlerts.getState().tell([
    { id: `similar:${incident.id}:${found.id}`, at: new Date(nowMs).toISOString(), title: 'Could be the same search', body: similarLine(found), urgent: false, section: 'incident' },
  ])
}

/**
 * "Open that one". Nothing is put together and nothing is closed: the crew is
 * on the other search from now on. `from`: the open search it was said on. It
 * is said on the other side then too, which is the way back.
 */
export function openSimilar(id: string, from: string | null = null): void {
  const all = useIncidents.getState().visible()
  const other = all.find((i) => i.id === id)
  if (!other) return toast('That search is no longer on this phone.', 'error')
  const left = all.find((i) => i.id === from)
  if (left) useSimilar.getState().tell(id, [left.id])
  useIncidents.getState().goOnWith(id)
  useStartDraft.getState().close()
  goToTop('incident')
  toast(
    `You are on ${other.incident_number}. ${left ? `${left.incident_number} is still open.` : 'Your answers are kept: "Continue the search you started", further down.'}`,
    'success',
  )
}
