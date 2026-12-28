import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly, drain, putBack, type FailedOp } from '@/lib/opQueue'
import { newId } from '@/lib/newId'
import { isUnsentIncident } from '@/store/useIncidents'
import type { HazardSeverity, HazardType, IncidentHazard } from '@/lib/command'

/**
 * Hazards on the incident (`incident_hazards`, contract N7): what command has
 * marked and what crews have reported — a fuel spill, a submerged object, a
 * current strong enough to matter.
 *
 * A crew reports one at its own position. The report is queued like every
 * other capture, because the hazard a crew has just found is exactly the one
 * worth recording before the signal comes back. The row carries an id made on
 * the phone and is sent as an insert that does nothing if that id is already
 * there, so a report whose answer was lost is never filed twice.
 */

interface Report {
  hazard: IncidentHazard
  attempts?: number
}

interface FailedReport {
  hazard: IncidentHazard
  reason: string
}

export interface NewHazard {
  hazard_type: HazardType
  severity: HazardSeverity
  lat: number
  lon: number
  label?: string
  description?: string
  radius_m?: number | null
}

interface HazardState {
  byIncident: Record<string, IncidentHazard[]>
  outbox: Report[]
  failed: FailedReport[]
  syncing: boolean
  ownerId: string | null

  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  subscribe: (incidentId: string) => () => void
  report: (incidentId: string, input: NewHazard) => Promise<IncidentHazard | null>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

function upsertRow(list: IncidentHazard[], row: IncidentHazard): IncidentHazard[] {
  const i = list.findIndex((h) => h.id === row.id)
  if (i < 0) return [row, ...list]
  const next = [...list]
  next[i] = row
  return next
}

/** The cached hazards plus any report still waiting to go. */
export function visibleHazards(
  cached: IncidentHazard[],
  outbox: Report[],
  incidentId: string,
): IncidentHazard[] {
  let list = cached
  for (const r of outbox) {
    if (r.hazard.incident_id === incidentId && !list.some((h) => h.id === r.hazard.id)) {
      list = [r.hazard, ...list]
    }
  }
  return list
}

async function send({ hazard }: Report) {
  const { id, incident_id, reported_by, hazard_type, severity, label, description, lat, lng, radius_m, created_at } = hazard
  return supabase
    .from('incident_hazards')
    .upsert(
      { id, incident_id, reported_by, hazard_type, severity, label, description, lat, lng, radius_m, active: true, created_at },
      { onConflict: 'id', ignoreDuplicates: true },
    )
}

/** The outbox as the queue lib/opQueue empties. */
const queue = {
  get: () => {
    const { outbox, failed, syncing, ownerId } = useHazards.getState()
    return {
      pending: outbox,
      failed: failed.map((f): FailedOp<Report> => ({ op: { hazard: f.hazard }, reason: f.reason, failedAt: '' })),
      syncing,
      ownerId,
    }
  },
  set: (n: { pending?: Report[]; failed?: FailedOp<Report>[]; syncing?: boolean }) =>
    useHazards.setState({
      ...(n.pending ? { outbox: n.pending } : {}),
      ...(n.failed ? { failed: n.failed.map((f) => ({ hazard: f.op.hazard, reason: f.reason })) } : {}),
      ...(n.syncing === undefined ? {} : { syncing: n.syncing }),
    }),
}

export const useHazards = create<HazardState>()(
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
          if (!setAsideFor('hazards', get().ownerId, { outbox: get().outbox, failed: get().failed })) return
          get().clearLocal()
        }
        if (uid) {
          const back = takeUnsent('hazards', uid)
          if (back) set({ ownerId: uid, outbox: prependFrom(back, 'outbox', get().outbox), failed: prependFrom(back, 'failed', get().failed) })
        }
        if (uid) set({ ownerId: uid })
        if (!online()) return
        await get().flush()
        if (!(await signedInId())) return
        const { data, error } = await supabase
          .from('incident_hazards')
          .select(
            'id, incident_id, reported_by, hazard_type, severity, label, description, lat, lng, radius_m, geom_geojson, active, expires_at, created_at',
          )
          .eq('incident_id', incidentId)
          .eq('active', true)
          .order('created_at', { ascending: false })
        if (error) {
          console.warn('hazards load failed', errorMessage(error))
          return
        }
        set({
          byIncident: {
            ...get().byIncident,
            [incidentId]: (data ?? []) as IncidentHazard[],
          },
        })
      },

      flush: async () => {
        await drain<Report>({
          name: 'hazards',
          ...queue,
          signedInId,
          row: (r) => r.hazard.id,
          waits: (r) => isUnsentIncident(r.hazard.incident_id),
          send,
          landed: ({ hazard }) => {
            const list = get().byIncident[hazard.incident_id] ?? []
            set({ byIncident: { ...get().byIncident, [hazard.incident_id]: upsertRow(list, hazard) } })
          },
        })
      },

      subscribe: (incidentId) => {
        const channel = supabase
          .channel(`navmate-hazards-${incidentId}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'incident_hazards',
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
              const row = payload.new as IncidentHazard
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
        const hazard: IncidentHazard = {
          id: newId(),
          incident_id: incidentId,
          reported_by: uid,
          hazard_type: input.hazard_type,
          severity: input.severity,
          label: input.label?.trim() || null,
          description: input.description?.trim() || null,
          // Command tables say lng.
          lat: input.lat,
          lng: input.lon,
          radius_m: input.radius_m ?? null,
          geom_geojson: null,
          active: true,
          expires_at: null,
          created_at: new Date().toISOString(),
        }
        set({ ownerId: uid, outbox: [...get().outbox, { hazard }] })
        await briefly(get().flush())
        return hazard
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
      name: 'navmate.hazards.v1',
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
