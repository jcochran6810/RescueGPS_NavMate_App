import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { prependFrom, setAsideFor, takeUnsent } from '@/lib/accountStash'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { briefly, drain, NotYet, putBack, type FailedOp, type SentAnswer } from '@/lib/opQueue'
import { isRefusal } from '@/lib/retry'
import { buildReport, isSearchTableMissing, type ReportInput, type Row, type SearchResult } from '@/lib/searchReport'
import { supabase } from '@/lib/supabase'
import { useAssignments } from '@/store/useAssignments'
import { isUnsentIncident, useIncidents } from '@/store/useIncidents'
import { marksWaitFor, useSearchAreas } from '@/store/useSearchAreas'

/**
 * "Searched, nothing found" and "Found", kept on the phone until command's
 * server has them.
 *
 * A report is up to three writes: the search itself (`search_efforts`), the
 * entry command sees in its feed (`field_events`), and the new status of the
 * task or river segment. The first two are this queue; the status goes through
 * the queue its own store already has, a segment's only after the search is
 * in, because command starts its own record of the segment from the status.
 *
 * Both rows carry an id made here and are sent as inserts that do nothing when
 * the id is already there, so a report whose answer was lost is filed once.
 */

interface About {
  /** `search_efforts.client_id`. */
  id: string
  incidentId: string
  title: string
  result: SearchResult
  percentCompleted: number | null
  /** When the crew reported it. */
  at: string
}

/** A report still to go, and what of it. */
export interface WaitingReport extends About {
  /** The rows still to send. Null: in, or not wanted by this database. */
  effort: Row | null
  event: Row | null
  /** The database has no place for the search itself yet: only the entry in command's log goes. */
  logOnly?: boolean
  attempts?: number
  /** Why command does not have it although there is signal. Kept, and tried again. */
  held?: string
}

export interface ReceivedReport extends About {
  /** When the server confirmed it. */
  receivedAt: string
  logOnly?: boolean
}

type Refused = FailedOp<WaitingReport>

/** Reports kept on the phone's list once they are in. */
const KEPT = 10
const NOT_ON_INCIDENT = 'You are not on this search in command\'s system.'

export type NewReport = Omit<ReportInput, 'userId' | 'endedAt' | 'startedAt'>

interface SearchReportState {
  /** Oldest first. */
  pending: WaitingReport[]
  /** Refused by the server, with the reason. */
  failed: Refused[]
  /** Newest first, the last few. */
  received: ReceivedReport[]
  ownerId: string | null
  syncing: boolean

  /** Puts another person's reports away and gets this one's back. */
  load: () => Promise<void>
  /** The id of the report, or null when nobody is signed in here. */
  report: (input: NewReport) => Promise<string | null>
  flush: () => Promise<void>
  /** Throw a held one away. Nothing else can be: it is on its way. */
  dismiss: (id: string) => void
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const insert = (table: string, onConflict: string, row: Row) =>
  supabase.from(table).upsert(row, { onConflict, ignoreDuplicates: true })

async function send(op: WaitingReport): Promise<SentAnswer<WaitingReport>> {
  let left: WaitingReport = { ...op, held: undefined }
  /** The search was refused, or refused as from somebody who is not on it. */
  let refused: SentAnswer<WaitingReport> | null = null
  let outside = false

  if (op.effort) {
    const effort = op.effort
    const go = () => insert('search_efforts', 'incident_id,client_id', effort)
    let answer = await go()
    // Not on the search yet: ask to be put on it (a team's own search needs no approval) and try once more.
    if (answer.error?.code === '42501' && (await useIncidents.getState().ensureParticipant(op.incidentId))) answer = await go()
    const { error, status } = answer
    if (!error) left = { ...left, effort: null }
    else if (isSearchTableMissing(error)) left = { ...left, effort: null, logOnly: true }
    else if (!isRefusal(error, status)) return { error, status, left }
    else {
      outside = error.code === '42501'
      refused = { error, status, left }
    }
  }
  if (op.event) {
    const { error, status } = await insert('field_events', 'client_id', op.event)
    // The search itself is enough for command to have it.
    if (error && (refused || left.logOnly || !isRefusal(error, status))) return { error, status, left }
    left = { ...left, event: null }
  }
  if (outside) {
    // Command leaves the entry out as well: the database marks it as from
    // outside. It can be allowed once the crew has joined, so it is never
    // thrown away for this.
    const message = refused?.error instanceof Object ? String((refused.error as { message?: unknown }).message ?? '') : ''
    const held = !message || /row-level security/i.test(message) ? NOT_ON_INCIDENT : message
    return { error: new NotYet(held), left: { ...left, held } }
  }
  // Refused as a search, but the entry got through and carries all of it.
  return { error: null, left }
}

export const useSearchReports = create<SearchReportState>()(
  persist(
    (set, get) => ({
      pending: [],
      failed: [],
      received: [],
      ownerId: null,
      syncing: false,

      load: async () => {
        const uid = await currentUserId()
        if (uid) takeOver(uid)
      },

      report: async (input) => {
        const uid = await currentUserId()
        if (!uid || !takeOver(uid)) return null
        const { task, segment } = input
        // The search the task belongs to, whichever one is open by now.
        const incidentId = task?.incident_id ?? segment?.incident_id ?? input.incidentId
        const endedAt = new Date().toISOString()
        const startedAt = segment
          ? (useSearchAreas.getState().startedAt[segment.id] ?? null)
          : task
            ? (useAssignments.getState().startedAt[task.id] ?? null)
            : null
        const { id, title, effort, event } = buildReport({ ...input, incidentId, userId: uid, startedAt, endedAt }, newId())
        const percentCompleted = input.result === 'negative' ? input.percentCompleted : null
        // Kept on the phone before anything is sent.
        set({
          pending: [
            ...get().pending.filter((r) => r.id !== id),
            { id, incidentId, title, result: input.result, percentCompleted, at: endedAt, effort, event },
          ],
        })
        // At once and together: the crew may close the app in the next second.
        const status = segment
          ? useSearchAreas.getState().markSegment(segment, input.result === 'negative' ? 'negative' : 'completed', { at: endedAt, reportId: id })
          : task
            ? useAssignments.getState().setStatus(task, input.result === 'negative' ? 'negative' : 'found', {
                at: endedAt,
                percentCompleted,
                crewTired: input.crewTired,
                note: input.note.trim(),
              })
            : null
        await briefly(Promise.all([get().flush(), status]))
        return id
      },

      flush: async () => {
        const uid = await currentUserId()
        if (uid && !takeOver(uid)) return
        await drain<WaitingReport>({
          name: 'search reports',
          get,
          set,
          signedInId,
          row: (r) => r.id,
          waits: (r) => isUnsentIncident(r.incidentId),
          send,
          landed: ({ id, incidentId, title, result, percentCompleted, at }, { left }) =>
            set({
              received: [
                { id, incidentId, title, result, percentCompleted, at, receivedAt: new Date().toISOString(), ...(left?.logOnly ? { logOnly: true } : {}) },
                ...get().received.filter((r) => r.id !== id),
              ].slice(0, KEPT),
            }),
        })
        // The marks on the river segments they belong to.
        await useSearchAreas.getState().flushMarks()
      },

      dismiss: (id) => set({ pending: get().pending.filter((r) => r.id !== id || !r.held) }),

      retryFailed: async (which) => {
        const next = putBack<WaitingReport>(get(), which)
        if (!next) return
        set(next)
        await get().flush()
      },

      discardFailed: () => set({ failed: [] }),

      clearLocal: () => set({ pending: [], failed: [], received: [], ownerId: null }),
    }),
    {
      name: 'navmate.searchreports.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ pending: s.pending, failed: s.failed, received: s.received, ownerId: s.ownerId }),
    },
  ),
)

marksWaitFor((reportId) => useSearchReports.getState().pending.some((r) => r.id === reportId))

/** Another account on this phone: its unsent reports are set aside under it, not lost. */
function takeOver(uid: string): boolean {
  const s = useSearchReports.getState()
  if (s.ownerId && s.ownerId !== uid) {
    if (!setAsideFor('searchreports', s.ownerId, { pending: s.pending, failed: s.failed })) return false
    s.clearLocal()
  }
  const back = takeUnsent('searchreports', uid)
  const now = useSearchReports.getState()
  if (back || now.ownerId !== uid) {
    useSearchReports.setState({
      ownerId: uid,
      ...(back ? { pending: prependFrom(back, 'pending', now.pending), failed: prependFrom(back, 'failed', now.failed) } : {}),
    })
  }
  return true
}
