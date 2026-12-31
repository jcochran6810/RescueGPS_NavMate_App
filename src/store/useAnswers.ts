import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { prependFrom, setAsideFor, takeUnsent } from '@/lib/accountStash'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { drain, putBack, thrownAway, type FailedOp } from '@/lib/opQueue'
import { phoneStorage } from '@/lib/phoneStorage'
import { errorMessage, supabase } from '@/lib/supabase'
import { KEPT_AT_COMMAND } from '@/lib/wizard/incidentRow'
import type { By, Entry } from '@/lib/wizard/answerStates.js'
import { useAuth } from '@/store/useAuth'
import { isUnsentIncident, sendToSearch, useIncidents } from '@/store/useIncidents'
import { isUnsentPerson, personIdNow, useVictims } from '@/store/useVictims'

/**
 * Who answered what about a search, and when: one entry an answer on the
 * incident's record (`timeline_events`), which command reads and writes too.
 * The answer itself is in the incident or the person; the entry is what makes
 * "Command, 7:56 PM" and "it said Yes before" possible, and it is how a crew
 * sends command something command decides about (`proposal`).
 *
 * Only added, never changed: a corrected answer is another entry, and so is
 * taking one back ('undo') or command keeping its own ('keep'). Of that table
 * this app reads these kinds and nothing else.
 */
export interface AnswerRow extends Entry {
  id: string
  incident_id: string
  event_type: 'note_added'
  description: string
  details: Record<string, unknown>
  recorded_by: string | null
  created_at: string
}
interface Op {
  kind: 'create'
  row: AnswerRow
  attempts?: number
}

interface AnswersState {
  /** As the server has them, by incident, oldest first. No entry: not read yet. */
  byIncident: Record<string, AnswerRow[]>
  pending: Op[]
  failed: FailedOp<Op>[]
  syncing: boolean
  ownerId: string | null
  /** Questions somebody put away on this phone, as `incident:person:key`. */
  putAway: string[]

  /** Put it on the record. The id, or null when nobody is signed in. */
  say: (incidentId: string, description: string, details: Record<string, unknown>) => Promise<string | null>
  load: (incidentId: string) => Promise<void>
  subscribe: (incidentId: string) => () => void
  setAway: (key: string, away: boolean) => void
  flush: () => Promise<void>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const COLUMNS = 'id, incident_id, event_type, description, details, recorded_by, created_at'
const KINDS = ['start', 'answer', 'undo', 'keep']
const online = () => typeof navigator === 'undefined' || navigator.onLine
const byTime = (rows: AnswerRow[]) => [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))

/** What this app never shows is not kept: that it was answered, by whom and when, is. */
export function kept(row: AnswerRow): AnswerRow {
  const hide = (a: Record<string, unknown>) => (KEPT_AT_COMMAND.includes(String(a.key)) ? { ...a, value: null, from: null } : a)
  const d = hide(row.details)
  const own = d === row.details && !Array.isArray(d.answers)
  if (own) return row
  return {
    ...row,
    ...(d === row.details ? {} : { description: '' }),
    details: { ...d, ...(Array.isArray(d.answers) ? { answers: (d.answers as Record<string, unknown>[]).map(hide) } : {}) },
  }
}

/** Everything on the record, with what this phone still has to send. */
export function entriesOf(s: Pick<AnswersState, 'byIncident' | 'pending' | 'failed'>, incidentId: string): AnswerRow[] {
  const here = [...s.failed.map((f) => f.op), ...s.pending].map((op) => op.row).filter((r) => r.incident_id === incidentId)
  const there = s.byIncident[incidentId] ?? []
  const ids = new Set(there.map((r) => r.id))
  return byTime([...there, ...here.filter((r) => !ids.has(r.id))])
}

/** Who is answering, in the words command shows. */
export function myself(): By {
  const { user, profile } = useAuth.getState()
  return { id: user?.id ?? null, label: profile?.call_sign?.trim() || profile?.full_name?.trim() || 'Crew' }
}

async function send(op: Op) {
  const { row } = op
  const { personId } = row.details
  const details = typeof personId === 'string' ? { ...row.details, personId: personIdNow(personId) } : row.details
  const answer = await sendToSearch(row.incident_id, () => supabase.from('timeline_events').insert({ ...row, details }))
  // Sent before, and the answer was lost on the way back.
  return (answer.error as { code?: string } | null)?.code === '23505' ? { error: null } : answer
}

export const useAnswers = create<AnswersState>()(
  persist(
    (set, get) => {
      const arrived = (incidentId: string, rows: AnswerRow[]) => {
        const now = get().byIncident[incidentId] ?? []
        const ids = new Set(rows.map((r) => r.id))
        set({ byIncident: { ...get().byIncident, [incidentId]: byTime([...now.filter((r) => !ids.has(r.id)), ...rows.map(kept)]) } })
      }
      return {
        byIncident: {},
        pending: [],
        failed: [],
        syncing: false,
        ownerId: null,
        putAway: [],

        say: async (incidentId, description, details) => {
          const uid = await currentUserId()
          if (!uid || !takeOver(uid)) return null
          // Never at the time of an earlier one: the order they were given in is the order they are read in.
          const last = Math.max(0, ...get().pending.map((op) => Date.parse(op.row.created_at)))
          const row: AnswerRow = {
            id: newId(), incident_id: incidentId, event_type: 'note_added', description, details,
            recorded_by: uid, created_at: new Date(Math.max(Date.now(), last + 1)).toISOString(),
          }
          set({ pending: [...get().pending, { kind: 'create', row }] })
          // Not waited for: it is saved, and the crew goes on to the next one.
          void get().flush()
          return row.id
        },

        load: async (incidentId) => {
          const uid = await currentUserId()
          if (uid && !takeOver(uid)) return
          if (!online()) return
          await get().flush()
          if (!(await signedInId()) || isUnsentIncident(incidentId)) return
          const { data, error } = await supabase
            .from('timeline_events').select(COLUMNS)
            .eq('incident_id', incidentId).in('details->>kind', KINDS)
            // Newest first: the server hands out 1,000 at most, and the last answer counts.
            .order('created_at', { ascending: false })
          if (error) console.warn('answers failed', errorMessage(error))
          else arrived(incidentId, (data ?? []) as unknown as AnswerRow[])
        },

        subscribe: (incidentId) => {
          const channel = supabase
            .channel(`navmate-answers-${incidentId}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'timeline_events', filter: `incident_id=eq.${incidentId}` }, (p) => {
              const row = p.new as AnswerRow
              if (KINDS.includes(String(row.details?.kind))) arrived(incidentId, [row])
            })
            .subscribe((status) => {
              if (status === 'SUBSCRIBED') void get().load(incidentId)
            })
          return () => void supabase.removeChannel(channel)
        },

        setAway: (key, away) => set({ putAway: [...get().putAway.filter((k) => k !== key), ...(away ? [key] : [])] }),

        flush: async () => {
          await drain<Op>({
            name: 'answers',
            get,
            set,
            signedInId,
            row: (op) => op.row.id,
            waits: ({ row }) => isUnsentIncident(row.incident_id) || (typeof row.details.personId === 'string' && isUnsentPerson(row.details.personId)),
            send,
            landed: ({ row }) => arrived(row.incident_id, [row]),
          })
        },

        retryFailed: async (which) => {
          const next = putBack<Op>(get(), which)
          if (!next) return
          set(next)
          await get().flush()
        },
        discardFailed: () => set(thrownAway<Op>(get(), (op) => op.row.id)),
        clearLocal: () => set({ byIncident: {}, pending: [], failed: [], ownerId: null, putAway: [] }),
      }
    },
    {
      name: 'navmate.answers.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ byIncident: s.byIncident, pending: s.pending, failed: s.failed, ownerId: s.ownerId, putAway: s.putAway }),
    },
  ),
)

/** What an answer waited for, the search or the person, is on the server now: it follows at once. */
function follow(now: { pending: unknown[] }, was: { pending: unknown[] }): void {
  if (now.pending.length < was.pending.length && useAnswers.getState().pending.length > 0) void useAnswers.getState().flush()
}
useIncidents.subscribe(follow)
useVictims.subscribe(follow)

/** Another account on this phone: its unsent answers are set aside under it, not lost. */
function takeOver(uid: string): boolean {
  const s = useAnswers.getState()
  if (s.ownerId && s.ownerId !== uid) {
    if (!setAsideFor('answers', s.ownerId, { pending: s.pending, failed: s.failed })) return false
    s.clearLocal()
  }
  const back = takeUnsent('answers', uid)
  const now = useAnswers.getState()
  useAnswers.setState({
    ownerId: uid,
    ...(back ? { pending: prependFrom(back, 'pending', now.pending), failed: prependFrom(back, 'failed', now.failed) } : {}),
  })
  return true
}
