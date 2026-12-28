import { setAsideFor, takeUnsent, prependFrom, mapOf } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly, drain, putBack, type FailedOp, type SentAnswer } from '@/lib/opQueue'
import { changedNothing } from '@/lib/retry'
import {
  canMoveTo,
  isFinished,
  parsePolygon,
  type AssignmentStatus,
  type FieldAssignment,
} from '@/lib/command'

/**
 * Search assignments from command (`field_assignments`, contract N5).
 *
 * Command writes them; a crew reads the ones for this incident and moves the
 * status of its own through En route → Searching → Complete. Both halves have
 * to survive losing signal: the assignments are cached per incident, because
 * the crew most in need of their segment is the one that has just steamed out
 * of coverage to search it; and a status change is queued, because "we are
 * searching" tapped with no signal is still true when it arrives.
 *
 * The server lets a field unit change `status` and nothing else, and only on
 * rows tasked to them or their unit. A refused change is set aside after
 * bounded retries rather than wedging the queue, the same discipline as every
 * other queue in NavMate.
 */

interface StatusOp {
  id: string
  incident_id: string
  status: AssignmentStatus
  attempts?: number
  /** When it was tapped, which out of signal is not when it is sent. */
  at?: string
  /** What the crew said about the search, with a result status. */
  report?: { percentCompleted: number | null; crewTired: boolean; note: string }
}

/** Sent this long after the tap or later, the time of the tap goes with it. */
const LATE_MS = 60_000

/**
 * The column changes for one queued status, and the ones for a database that
 * does not have the result statuses and columns yet
 * (RescueGPS `s76_field_negative.sql`): the task then reads "Complete" and the
 * report itself says what was found.
 */
function statusPatch(op: StatusOp): { full: Record<string, unknown>; plain: Record<string, unknown> } {
  const result = op.status === 'negative' || op.status === 'found'
  const late = !!op.at && Date.now() - Date.parse(op.at) > LATE_MS
  const plain = { status: result ? 'complete' : op.status }
  if (op.report) {
    return {
      full: {
        status: op.status,
        completed_at: op.at,
        percent_completed: op.report.percentCompleted,
        crew_tired: op.report.crewTired,
        result_note: op.report.note || null,
      },
      plain,
    }
  }
  if (late && op.status === 'searching') return { full: { status: op.status, started_at: op.at }, plain }
  if (late && op.status === 'complete') return { full: { status: op.status, completed_at: op.at }, plain }
  return { full: plain, plain }
}

/** Refused because the result statuses or columns are not in this database. */
function resultsNotReady(e: unknown): boolean {
  return ['PGRST204', '42703', '23514', '42501'].includes(String((e as { code?: unknown } | null)?.code ?? ''))
}

type FailedStatusOp = FailedOp<StatusOp>

/** 'not_ready': this database cannot do it yet. */
export type TakeResult = 'yours' | 'taken' | 'not_on' | 'offline' | 'not_ready' | 'error'

interface AssignmentState {
  byIncident: Record<string, FieldAssignment[]>
  pending: StatusOp[]
  failed: FailedStatusOp[]
  syncing: boolean
  ownerId: string | null
  /** When this phone's crew started searching each task. */
  startedAt: Record<string, string>
  /** Tasks this phone took itself, so being given them is not told as news. */
  took: string[]

  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  /** Follow the incident's assignments live. Returns the unsubscribe. */
  subscribe: (incidentId: string) => () => void
  /** Move one of this crew's assignments on. False if the step is not allowed. */
  setStatus: (
    a: FieldAssignment,
    status: AssignmentStatus,
    report?: NonNullable<StatusOp['report']> & { at: string },
  ) => Promise<boolean>
  /**
   * Take a task that is for any crew. Asked of the server, never kept to send
   * later: two crews out of signal would both believe they have it.
   */
  take: (a: FieldAssignment) => Promise<TakeResult>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

/**
 * Put a row into the list, keeping what the list already knew about its
 * outline if this copy cannot be read.
 *
 * `segment_geom` is a geography, which PostgREST and Realtime both send as
 * EWKB hex (`parsePolygon` reads it). Should a copy ever arrive unreadable,
 * dropping a readable outline for it would erase the segment from the map on
 * the first status change.
 */
function mergeRow(list: FieldAssignment[], row: FieldAssignment): FieldAssignment[] {
  const i = list.findIndex((a) => a.id === row.id)
  if (i < 0) return [row, ...list]
  const prev = list[i]
  const keepGeom =
    parsePolygon(row.segment_geom) === null && parsePolygon(prev.segment_geom) !== null
  const next = [...list]
  next[i] = keepGeom ? { ...row, segment_geom: prev.segment_geom } : row
  return next
}

/** Cached rows with the queued status changes laid over them. */
export function withPendingStatus(
  list: FieldAssignment[],
  pending: StatusOp[],
): FieldAssignment[] {
  if (pending.length === 0) return list
  const latest = new Map<string, AssignmentStatus>()
  for (const op of pending) latest.set(op.id, op.status)
  return list.map((a) => (latest.has(a.id) ? { ...a, status: latest.get(a.id)! } : a))
}

async function fetchOne(id: string): Promise<FieldAssignment | null> {
  const { data } = await supabase
    .from('field_assignments')
    .select('*')
    .eq('id', id)
    .maybeSingle()
  return (data as FieldAssignment | null) ?? null
}

const NOT_YOURS = 'This task is not yours any more, so command does not have this status.'

async function change(id: string, patch: Record<string, unknown>): Promise<SentAnswer<StatusOp>> {
  const answer = await supabase.from('field_assignments').update(patch).eq('id', id).select('id, status')
  return {
    error: changedNothing(answer, NOT_YOURS) ?? answer.error,
    status: answer.status,
    row: { status: patch.status, ...(answer.data?.[0] as object | undefined) },
  }
}

async function send(op: StatusOp) {
  const { full, plain } = statusPatch(op)
  const answer = await change(op.id, full)
  return full !== plain && resultsNotReady(answer.error) ? change(op.id, plain) : answer
}

export const useAssignments = create<AssignmentState>()(
  persist(
    (set, get) => ({
      byIncident: {},
      pending: [],
      failed: [],
      syncing: false,
      ownerId: null,
      startedAt: {},
      took: [],

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && get().ownerId && get().ownerId !== uid) {
          // Another account: its unsent work is set aside under it, not lost.
          if (!setAsideFor('assignments', get().ownerId, { pending: get().pending, failed: get().failed, startedAt: get().startedAt })) return
          get().clearLocal()
        }
        if (uid) {
          const back = takeUnsent('assignments', uid)
          if (back) {
            set({
              ownerId: uid,
              pending: prependFrom(back, 'pending', get().pending),
              failed: prependFrom(back, 'failed', get().failed),
              startedAt: { ...mapOf<string>(back, 'startedAt'), ...get().startedAt },
            })
          }
        }
        if (uid) set({ ownerId: uid })
        if (!online()) return
        await get().flush()
        if (!(await signedInId())) return
        const { data, error } = await supabase
          .from('field_assignments')
          .select('*')
          .eq('incident_id', incidentId)
          .order('created_at', { ascending: false })
        if (error) {
          console.warn('assignments load failed', errorMessage(error))
          return
        }
        set({
          byIncident: {
            ...get().byIncident,
            [incidentId]: (data ?? []) as FieldAssignment[],
          },
        })
      },

      flush: async () => {
        await drain<StatusOp>({
          name: 'assignments',
          get,
          set,
          signedInId,
          row: (op) => op.id,
          send,
          landed: (op, { row }) => {
            const list = get().byIncident[op.incident_id] ?? []
            // As the server has it now: a "found" from the same crew stands
            // against an older or a lesser report, and the task then stays found.
            const status = (row?.status as AssignmentStatus | undefined) ?? op.status
            set({
              // In the cache before it leaves the queue.
              byIncident: {
                ...get().byIncident,
                [op.incident_id]: list.map((a) => (a.id === op.id ? { ...a, status } : a)),
              },
              // An earlier step the server refused must not come back over this one.
              failed: get().failed.filter((f) => f.op.id !== op.id),
            })
          },
        })
      },

      subscribe: (incidentId) => {
        const channel = supabase
          .channel(`navmate-assignments-${incidentId}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'field_assignments',
              filter: `incident_id=eq.${incidentId}`,
            },
            (payload) => {
              if (payload.eventType === 'DELETE') {
                const gone = (payload.old as { id?: string })?.id
                if (!gone) return
                set({
                  byIncident: {
                    ...get().byIncident,
                    [incidentId]: (get().byIncident[incidentId] ?? []).filter(
                      (a) => a.id !== gone,
                    ),
                  },
                })
                return
              }
              const row = payload.new as FieldAssignment
              if (!row?.id) return
              const list = get().byIncident[incidentId] ?? []
              const known = list.some((a) => a.id === row.id)
              set({
                byIncident: { ...get().byIncident, [incidentId]: mergeRow(list, row) },
              })
              // A new segment whose outline arrived as hex: fetch it once
              // through PostgREST, which hands the polygon over as GeoJSON.
              if (!known && row.segment_geom != null && parsePolygon(row.segment_geom) === null) {
                void fetchOne(row.id).then((full) => {
                  if (!full) return
                  set({
                    byIncident: {
                      ...get().byIncident,
                      [incidentId]: mergeRow(get().byIncident[incidentId] ?? [], full),
                    },
                  })
                })
              }
            },
          )
          .subscribe((status) => {
            // Rejoining after a drop may have missed changes.
            if (status === 'SUBSCRIBED') void get().load(incidentId)
          })
        return () => void supabase.removeChannel(channel)
      },

      setStatus: async (a, status, report) => {
        const current =
          withPendingStatus([a], get().pending)[0]?.status ?? a.status
        if (!canMoveTo(current, status)) return false
        const { at = new Date().toISOString(), ...said } = report ?? {}
        const { [a.id]: started, ...others } = get().startedAt
        set({
          pending: [
            ...get().pending,
            {
              id: a.id, incident_id: a.incident_id, status, at,
              ...(report ? { report: said as StatusOp['report'] } : {}),
            },
          ],
          // Kept from the first "searching" until the task is finished.
          startedAt:
            status === 'searching' ? { ...others, [a.id]: started ?? at }
              : isFinished(status) || !started ? others
                : { ...others, [a.id]: started },
        })
        await briefly(get().flush())
        return true
      },

      take: async (a) => {
        if (!online()) return 'offline'
        // Before asking: the changed row can arrive ahead of the answer.
        set({ took: [...get().took, a.id] })
        const { data, error } = await supabase.rpc('navmate_take_task', { p_task: a.id })
        if (data !== 'yours') set({ took: get().took.filter((id) => id !== a.id) })
        if (error) {
          console.warn('taking a task failed', errorMessage(error))
          return error.code === 'PGRST202' || error.code === '42883' ? 'not_ready' : 'error'
        }
        // Whoever has it now, the list says so at once.
        await get().load(a.incident_id)
        return data as TakeResult
      },

      retryFailed: async (which) => {
        const next = putBack<StatusOp>(get(), which)
        if (!next) return
        set(next)
        await get().flush()
      },

      discardFailed: () => set({ failed: [] }),

      clearLocal: () =>
        set({ byIncident: {}, pending: [], failed: [], ownerId: null, startedAt: {}, took: [] }),
    }),
    {
      name: 'navmate.assignments.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        byIncident: s.byIncident,
        pending: s.pending,
        failed: s.failed,
        ownerId: s.ownerId,
        startedAt: s.startedAt,
      }),
    },
  ),
)
