import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { supabase } from '@/lib/supabase'
import { isNoAnswer, describeError } from '@/lib/retry'
import { buildReport, isSearchTableMissing, type ReportInput, type Row, type SearchResult } from '@/lib/searchReport'
import { useAssignments } from '@/store/useAssignments'
import { useSearchAreas } from '@/store/useSearchAreas'
import { useIncidents } from '@/store/useIncidents'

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

export interface SentReport {
  /** `search_efforts.client_id`. */
  id: string
  incidentId: string
  ownerId: string
  title: string
  result: SearchResult
  percentCompleted: number | null
  at: string
  /** The rows still to send. Null once sent (or not wanted). */
  effort: Row | null
  event: Row | null
  attempts: number
  /** When the server confirmed it. */
  receivedAt: string | null
  /** Refused, and why. The phone stops trying. */
  problem: string | null
  /** Why command does not have it although there is signal. The phone keeps it and goes on trying. */
  held?: string | null
}

const MAX_ATTEMPTS = 3
const NOT_ON_INCIDENT = 'You are not on this incident in command\'s system.'
/** Reports kept on the phone's list once they are in. */
const KEPT = 10

export type NewReport = Omit<ReportInput, 'userId' | 'endedAt' | 'startedAt'>

interface SearchReportState {
  reports: SentReport[]
  ownerId: string | null
  syncing: boolean
  report: (input: NewReport) => Promise<SentReport | null>
  flush: () => Promise<void>
  dismiss: (id: string) => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

export const isWaiting = (r: SentReport) => r.effort !== null || r.event !== null

/** Finished ones are trimmed to the newest few; a waiting one is never dropped. */
function trim(list: SentReport[]): SentReport[] {
  let done = 0
  return list.filter((r) => isWaiting(r) || (done += 1) <= KEPT)
}

export const useSearchReports = create<SearchReportState>()(
  persist(
    (set, get) => {
      const patch = (id: string, p: Partial<SentReport>) =>
        set({ reports: get().reports.map((r) => (r.id === id ? { ...r, ...p } : r)) })

      /** A different sign-in: the last crew's unsent reports wait under their own name. */
      const takeOver = (uid: string): boolean => {
        const owner = get().ownerId
        if (owner && owner !== uid) {
          if (!setAsideFor('searchreports', owner, { reports: get().reports.filter(isWaiting) })) return false
          get().clearLocal()
        }
        const back = takeUnsent('searchreports', uid)
        set({ ownerId: uid, ...(back ? { reports: prependFrom(back, 'reports', get().reports) } : {}) })
        return true
      }

      return {
        reports: [],
        ownerId: null,
        syncing: false,

        report: async (input) => {
          const uid = (await supabase.auth.getSession()).data.session?.user?.id
          if (!uid || !takeOver(uid)) return null
          const endedAt = new Date().toISOString()
          const startedAt = input.segment
            ? (useSearchAreas.getState().startedAt[input.segment.id] ?? null)
            : input.task
              ? (useAssignments.getState().startedAt[input.task.id] ?? null)
              : null
          const built = buildReport({ ...input, userId: uid, startedAt, endedAt }, newId())
          const entry: SentReport = {
            id: built.id,
            incidentId: input.incidentId,
            ownerId: uid,
            title: built.title,
            result: input.result,
            percentCompleted: input.result === 'negative' ? input.percentCompleted : null,
            at: endedAt,
            effort: built.effort,
            event: built.event,
            attempts: 0,
            receivedAt: null,
            problem: null,
            held: null,
          }
          // Kept on the phone before anything is sent.
          set({ reports: trim([entry, ...get().reports.filter((r) => r.id !== entry.id)]) })
          if (input.segment) {
            await useSearchAreas.getState().markSegment(input.segment, input.result === 'negative' ? 'negative' : 'completed', {
              at: endedAt,
              reportId: entry.id,
            })
          } else if (input.task) {
            await useAssignments.getState().setStatus(input.task, input.result === 'negative' ? 'negative' : 'found', {
              at: endedAt,
              percentCompleted: entry.percentCompleted,
              crewTired: input.crewTired,
              note: input.note.trim(),
            })
          }
          await get().flush()
          return get().reports.find((r) => r.id === entry.id) ?? entry
        },

        flush: async () => {
          const release = () =>
            useSearchAreas.getState().flushMarks((id) => !get().reports.some((r) => r.id === id && isWaiting(r)))
          if (!get().reports.some(isWaiting)) return release()
          if (!online() || get().syncing) return
          const uid = (await supabase.auth.getSession()).data.session?.user?.id
          if (!uid) return
          set({ syncing: true })
          try {
            // Oldest first; one that is refused does not hold back the rest.
            const tried = new Set<string>()
            for (;;) {
              const next = [...get().reports].reverse().find((r) => isWaiting(r) && r.ownerId === uid && !tried.has(r.id))
              if (!next) break
              const { id } = next
              tried.add(id)
              const now = () => get().reports.find((r) => r.id === id)
              const steps = [
                { key: 'effort' as const, table: 'search_efforts', conflict: 'incident_id,client_id' },
                { key: 'event' as const, table: 'field_events', conflict: 'client_id' },
              ]
              let refused: string | null = null
              let outside: string | null = null
              for (const s of steps) {
                const row = now()?.[s.key]
                if (!row) continue
                const send = () => supabase.from(s.table).upsert(row, { onConflict: s.conflict, ignoreDuplicates: true })
                let { error, status } = await send()
                // Not on the incident: ask to be put on it (a team's own search needs no approval) and try once more.
                if (s.key === 'effort' && error?.code === '42501' && (await useIncidents.getState().ensureParticipant(next.incidentId))) {
                  ;({ error, status } = await send())
                }
                if (!error) {
                  // The search table alone is enough for command to have it. The
                  // entry alone is not while the search is refused as from
                  // somebody outside: command leaves that one out.
                  patch(id, { [s.key]: null, ...(outside ? {} : { receivedAt: now()?.receivedAt ?? new Date().toISOString(), held: null }) })
                } else if (isNoAnswer(error, status)) {
                  return
                } else if (s.key === 'effort' && error.code === '42501') {
                  outside = /row-level security/i.test(describeError(error)) ? NOT_ON_INCIDENT : describeError(error)
                } else if (s.key === 'effort' && isSearchTableMissing(error)) {
                  patch(id, { effort: null })
                } else {
                  refused = describeError(error)
                }
              }
              const r = now()
              if (!r) continue
              if (outside) {
                // It can be allowed once the crew has joined: never thrown away for this.
                patch(id, { held: outside })
                continue
              }
              if (!refused) continue
              if (r.attempts + 1 < MAX_ATTEMPTS) patch(id, { attempts: r.attempts + 1 })
              // Given up on. When the other row got through, command has the report.
              else patch(id, { effort: null, event: null, problem: r.receivedAt ? null : refused })
            }
          } finally {
            set({ syncing: false, reports: trim(get().reports) })
            await release()
          }
        },

        dismiss: (id) => set({ reports: get().reports.filter((r) => r.id !== id || (isWaiting(r) && !r.held)) }),
        clearLocal: () => set({ reports: [], ownerId: null }),
      }
    },
    {
      name: 'navmate.searchreports.v1',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ reports: s.reports, ownerId: s.ownerId }),
    },
  ),
)
