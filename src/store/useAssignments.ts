import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { supabase, errorMessage } from '@/lib/supabase'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly, drain, putBack, type FailedOp } from '@/lib/opQueue'
import { changedNothing } from '@/lib/retry'
import {
  canMoveTo,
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
}

type FailedStatusOp = FailedOp<StatusOp>

interface AssignmentState {
  byIncident: Record<string, FieldAssignment[]>
  pending: StatusOp[]
  failed: FailedStatusOp[]
  syncing: boolean
  ownerId: string | null

  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  /** Follow the incident's assignments live. Returns the unsubscribe. */
  subscribe: (incidentId: string) => () => void
  /** Move one of this crew's assignments on. False if the step is not allowed. */
  setStatus: (a: FieldAssignment, status: AssignmentStatus) => Promise<boolean>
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

async function send(op: StatusOp) {
  const answer = await supabase
    .from('field_assignments')
    .update({ status: op.status })
    .eq('id', op.id)
    .select('id')
  return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
}

export const useAssignments = create<AssignmentState>()(
  persist(
    (set, get) => ({
      byIncident: {},
      pending: [],
      failed: [],
      syncing: false,
      ownerId: null,

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && get().ownerId && get().ownerId !== uid) {
          // Another account: its unsent work is set aside under it, not lost.
          if (!setAsideFor('assignments', get().ownerId, { pending: get().pending, failed: get().failed })) return
          get().clearLocal()
        }
        if (uid) {
          const back = takeUnsent('assignments', uid)
          if (back) set({ ownerId: uid, pending: prependFrom(back, 'pending', get().pending), failed: prependFrom(back, 'failed', get().failed) })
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
          landed: (op) => {
            const list = get().byIncident[op.incident_id] ?? []
            set({
              // In the cache before it leaves the queue.
              byIncident: {
                ...get().byIncident,
                [op.incident_id]: list.map((a) => (a.id === op.id ? { ...a, status: op.status } : a)),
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

      setStatus: async (a, status) => {
        const current =
          withPendingStatus([a], get().pending)[0]?.status ?? a.status
        if (!canMoveTo(current, status)) return false
        set({
          pending: [...get().pending, { id: a.id, incident_id: a.incident_id, status }],
        })
        await briefly(get().flush())
        return true
      },

      retryFailed: async (which) => {
        const next = putBack<StatusOp>(get(), which)
        if (!next) return
        set(next)
        await get().flush()
      },

      discardFailed: () => set({ failed: [] }),

      clearLocal: () =>
        set({ byIncident: {}, pending: [], failed: [], ownerId: null }),
    }),
    {
      name: 'navmate.assignments.v1',
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        byIncident: s.byIncident,
        pending: s.pending,
        failed: s.failed,
        ownerId: s.ownerId,
      }),
    },
  ),
)
