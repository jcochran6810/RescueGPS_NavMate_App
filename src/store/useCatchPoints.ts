import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly, drain, putBack, type FailedOp } from '@/lib/opQueue'
import { newId } from '@/lib/newId'
import { isUnsentIncident } from '@/store/useIncidents'
import type { CatchPoint, CatchPointKind } from '@/lib/command'

/**
 * Catch points (RescueGPS Narrow Water Search NW5, table `catch_points`):
 * places on the water a crew has seen that may hold a subject or an object —
 * a strainer, a log jam, an eddy, a low-head dam, a snag. A crew reports one
 * at its own position; command sees it on its map with when its drift cloud
 * gets there, and command's own catch points show here.
 *
 * Queued exactly like a hazard report: an id made on the phone, an insert
 * that does nothing if that id is already there, so a lost answer never files
 * the point twice. A database without the table refuses the report; it is
 * moved to `failed` with the reason.
 */

interface Report {
  point: CatchPoint
  attempts?: number
}

interface FailedReport {
  point: CatchPoint
  reason: string
}

export interface NewCatchPoint {
  kind: CatchPointKind
  lat: number
  lon: number
  label?: string
  notes?: string
}

interface CatchPointState {
  byIncident: Record<string, CatchPoint[]>
  outbox: Report[]
  failed: FailedReport[]
  syncing: boolean
  ownerId: string | null

  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  subscribe: (incidentId: string) => () => void
  report: (incidentId: string, input: NewCatchPoint) => Promise<CatchPoint | null>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

function upsertRow(list: CatchPoint[], row: CatchPoint): CatchPoint[] {
  const i = list.findIndex((h) => h.id === row.id)
  if (i < 0) return [row, ...list]
  const next = [...list]
  next[i] = row
  return next
}

/** The cached points plus any report still waiting to go; deleted ones left out. */
export function visibleCatchPoints(
  cached: CatchPoint[],
  outbox: Report[],
  incidentId: string,
): CatchPoint[] {
  let list = cached.filter((p) => !p.deleted_at)
  for (const r of outbox) {
    if (r.point.incident_id === incidentId && !list.some((h) => h.id === r.point.id)) {
      list = [r.point, ...list]
    }
  }
  return list
}

async function send({ point }: Report) {
  const { id, incident_id, reported_by, kind, label, notes, lat, lng, created_at } = point
  return supabase
    .from('catch_points')
    .upsert(
      { id, client_id: id, incident_id, reported_by, kind, label, notes, source: 'field', lat, lng, created_at },
      { onConflict: 'id', ignoreDuplicates: true },
    )
}

/** The outbox as the queue lib/opQueue empties. */
const queue = {
  get: () => {
    const { outbox, failed, syncing, ownerId } = useCatchPoints.getState()
    return {
      pending: outbox,
      failed: failed.map((f): FailedOp<Report> => ({ op: { point: f.point }, reason: f.reason, failedAt: '' })),
      syncing,
      ownerId,
    }
  },
  set: (n: { pending?: Report[]; failed?: FailedOp<Report>[]; syncing?: boolean }) =>
    useCatchPoints.setState({
      ...(n.pending ? { outbox: n.pending } : {}),
      ...(n.failed ? { failed: n.failed.map((f) => ({ point: f.op.point, reason: f.reason })) } : {}),
      ...(n.syncing === undefined ? {} : { syncing: n.syncing }),
    }),
}

export const useCatchPoints = create<CatchPointState>()(
  persist(
    (set, get) => ({
      byIncident: {},
      outbox: [],
      failed: [],
      syncing: false,
      ownerId: null,

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && get().ownerId && get().ownerId !== uid) {
          // Another account: its unsent work is set aside under it, not lost.
          if (!setAsideFor('catchpoints', get().ownerId, { outbox: get().outbox, failed: get().failed })) return
          get().clearLocal()
        }
        if (uid) {
          const back = takeUnsent('catchpoints', uid)
          if (back) set({ ownerId: uid, outbox: prependFrom(back, 'outbox', get().outbox), failed: prependFrom(back, 'failed', get().failed) })
        }
        if (uid) set({ ownerId: uid })
        if (!online()) return
        await get().flush()
        if (!(await signedInId())) return
        const { data, error } = await supabase
          .from('catch_points')
          .select('id, incident_id, kind, label, notes, source, lat, lng, reported_by, created_at, deleted_at')
          .eq('incident_id', incidentId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
        if (error) {
          console.warn('catch points load failed', errorMessage(error))
          return
        }
        set({
          byIncident: {
            ...get().byIncident,
            [incidentId]: (data ?? []) as CatchPoint[],
          },
        })
      },

      flush: async () => {
        await drain<Report>({
          name: 'catch points',
          ...queue,
          signedInId,
          row: (r) => r.point.id,
          waits: (r) => isUnsentIncident(r.point.incident_id),
          send,
          landed: ({ point }) => {
            const list = get().byIncident[point.incident_id] ?? []
            set({ byIncident: { ...get().byIncident, [point.incident_id]: upsertRow(list, point) } })
          },
        })
      },

      subscribe: (incidentId) => {
        const channel = supabase
          .channel(`navmate-catch-${incidentId}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'catch_points',
              filter: `incident_id=eq.${incidentId}`,
            },
            (payload) => {
              const list = get().byIncident[incidentId] ?? []
              if (payload.eventType === 'DELETE') {
                const gone = (payload.old as { id?: string })?.id
                if (gone) {
                  set({
                    byIncident: {
                      ...get().byIncident,
                      [incidentId]: list.filter((h) => h.id !== gone),
                    },
                  })
                }
                return
              }
              const row = payload.new as CatchPoint
              if (!row?.id) return
              set({
                byIncident: { ...get().byIncident, [incidentId]: upsertRow(list, row) },
              })
            },
          )
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') void get().load(incidentId)
          })
        return () => void supabase.removeChannel(channel)
      },

      report: async (incidentId, input) => {
        const uid = await currentUserId()
        if (!uid) return null
        const point: CatchPoint = {
          id: newId(),
          incident_id: incidentId,
          reported_by: uid,
          kind: input.kind,
          label: input.label?.trim() || null,
          notes: input.notes?.trim() || null,
          source: 'field',
          // Command tables say lng.
          lat: input.lat,
          lng: input.lon,
          created_at: new Date().toISOString(),
          deleted_at: null,
        }
        set({ ownerId: uid, outbox: [...get().outbox, { point }] })
        await briefly(get().flush())
        return point
      },

      retryFailed: async (which) => {
        const next = putBack(queue.get(), which)
        if (!next) return
        queue.set(next)
        await get().flush()
      },

      discardFailed: () => set({ failed: [] }),

      clearLocal: () =>
        set({ byIncident: {}, outbox: [], failed: [], ownerId: null }),
    }),
    {
      name: 'navmate.catchpoints.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        byIncident: s.byIncident,
        outbox: s.outbox,
        failed: s.failed,
        ownerId: s.ownerId,
      }),
    },
  ),
)
