import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly, drain, putBack, type FailedOp } from '@/lib/opQueue'
import { phoneStorage } from '@/lib/phoneStorage'
import { changedNothing } from '@/lib/retry'
import { prependFrom, setAsideFor, takeUnsent } from '@/lib/accountStash'
import { errorMessage, supabase } from '@/lib/supabase'
import { useAlerts } from '@/store/useAlerts'

/**
 * This crew's unit as command has it: what kind it is, and whether it is on
 * scene, on its way or going home. Command plans the search on it, and can
 * change it; so can the crew, who know it first.
 */
export type UnitStatus = 'available' | 'staging' | 'enroute' | 'onscene' | 'rtb' | 'unavailable'

export interface OwnUnit {
  id: string
  incident_id: string
  name: string | null
  unit_id: string | null
  resource_type: string | null
  status: UnitStatus | null
  /** Hours it can stay out. Not there: this database does not take it yet. */
  endurance_hrs?: number | string | null
}

export const UNIT_STATUS_LABEL: Record<UnitStatus, string> = {
  available: 'Ready at base',
  staging: 'Staging',
  enroute: 'On the way',
  onscene: 'On scene',
  rtb: 'Returning',
  unavailable: 'Released by command',
}
/** What a crew says itself. Only command releases a unit. */
export const CREW_STATUSES: UnitStatus[] = ['enroute', 'onscene', 'rtb', 'available']

export const UNIT_TYPE_LABEL: Record<string, string> = {
  boat: 'Boat', helicopter: 'Helicopter', aircraft: 'Airplane or drone', rescue: 'Rescue team or truck',
  dive: 'Dive team', k9: 'Dog team', engine: 'Fire engine', command: 'Command post', other: 'Other',
}

export type UnitPatch = Partial<Pick<OwnUnit, 'status' | 'resource_type'>> & { endurance_hrs?: number | null }
interface UnitOp {
  unitId: string
  incidentId: string
  patch: UnitPatch
  attempts?: number
}

interface OwnUnitState {
  /** Per search. */
  units: Record<string, OwnUnit>
  pending: UnitOp[]
  failed: FailedOp<UnitOp>[]
  syncing: boolean
  ownerId: string | null
  mine: (incidentId: string | null) => OwnUnit | null
  load: (incidentId: string, unitId: string) => Promise<void>
  subscribe: (incidentId: string, unitId: string) => () => void
  say: (unit: OwnUnit, patch: UnitPatch) => Promise<void>
  flush: () => Promise<void>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine
/** How new the newest copy of the row is that this phone has seen (ms): the live link can hand over an older one late. */
const newest = new Map<string, number>()
const isOlder = (id: string, updatedAt: unknown) => {
  const at = Date.parse(String(updatedAt))
  if (at < (newest.get(id) ?? 0)) return true
  if (Number.isFinite(at)) newest.set(id, at)
  return false
}
const NOT_YOURS = 'Command does not have this unit any more, or you are not on this search.'

/** Only what is shown: the row also has positions, which come many times a minute. */
const kept = (r: OwnUnit): OwnUnit => ({
  id: r.id, incident_id: r.incident_id, name: r.name, unit_id: r.unit_id, resource_type: r.resource_type, status: r.status,
  ...('endurance_hrs' in r ? { endurance_hrs: r.endurance_hrs } : {}),
})

/** With what this phone still has to send on top. */
export const withPendingUnit = (unit: OwnUnit, ops: UnitOp[]): OwnUnit =>
  ops.filter((op) => op.unitId === unit.id).reduce<OwnUnit>((u, op) => ({ ...u, ...op.patch }), unit)

export const useOwnUnit = create<OwnUnitState>()(
  persist(
    (set, get) => {
      const arrived = (raw: OwnUnit & { updated_at?: string }) => {
        if (isOlder(raw.id, raw.updated_at)) return
        const row = kept(raw)
        const before = get().mine(row.incident_id)
        const cached = get().units[row.incident_id]
        if (cached && JSON.stringify(cached) === JSON.stringify(row)) return
        set({ units: { ...get().units, [row.incident_id]: row } })
        const now = get().mine(row.incident_id)
        if (!before || !now?.status || before.id !== now.id || before.status === now.status) return
        useAlerts.getState().tell([
          {
            id: `unit:${row.id}:${row.status}:${Date.now()}`,
            at: new Date().toISOString(),
            title: `Your unit is now: ${UNIT_STATUS_LABEL[now.status] ?? now.status}`,
            body: 'Set at command, or by somebody else on your boat. If it is wrong, change it under Incident.',
            urgent: now.status === 'rtb' || now.status === 'unavailable',
            section: 'incident',
          },
        ])
      }
      return {
        units: {},
        pending: [],
        failed: [],
        syncing: false,
        ownerId: null,

        mine: (incidentId) => {
          const unit = incidentId ? get().units[incidentId] : undefined
          return unit ? withPendingUnit(unit, get().pending) : null
        },

        load: async (incidentId, unitId) => {
          const uid = await currentUserId()
          if (!uid) return
          if (get().ownerId && get().ownerId !== uid) {
            if (!setAsideFor('unit', get().ownerId, { pending: get().pending, failed: get().failed })) return
            get().clearLocal()
          }
          const back = takeUnsent('unit', uid)
          if (back) set({ pending: prependFrom(back, 'pending', get().pending), failed: prependFrom(back, 'failed', get().failed) })
          set({ ownerId: uid })
          if (!online() || !(await signedInId())) return
          // Every column: which ones there are says what this database takes.
          const { data, error } = await supabase.from('resources').select('*').eq('id', unitId).eq('incident_id', incidentId).maybeSingle()
          if (error) console.warn('own unit failed', errorMessage(error))
          else if (data) arrived(data as unknown as OwnUnit)
        },

        subscribe: (incidentId, unitId) => {
          const channel = supabase
            .channel(`navmate-own-unit-${unitId}`)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'resources', filter: `id=eq.${unitId}` }, (p) =>
              arrived(p.new as unknown as OwnUnit),
            )
            .subscribe((status) => {
              if (status === 'SUBSCRIBED') void get().load(incidentId, unitId)
            })
          return () => void supabase.removeChannel(channel)
        },

        say: async (unit, patch) => {
          set({
            ownerId: (await currentUserId()) ?? get().ownerId,
            pending: [...get().pending, { unitId: unit.id, incidentId: unit.incident_id, patch }],
          })
          await briefly(get().flush())
        },

        flush: async () => {
          await drain<UnitOp>({
            name: 'unit',
            get,
            set,
            signedInId,
            row: (op) => op.unitId,
            send: async (op) => {
              const answer = await supabase.from('resources').update(op.patch).eq('id', op.unitId).select('id, updated_at')
              return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status, row: answer.data?.[0] }
            },
            landed: (op, { row }) => {
              isOlder(op.unitId, row?.updated_at)
              const unit = get().units[op.incidentId]
              if (unit?.id === op.unitId) set({ units: { ...get().units, [op.incidentId]: { ...unit, ...op.patch } } })
            },
          })
        },

        retryFailed: async (which) => {
          const next = putBack<UnitOp>(get(), which)
          if (!next) return
          set(next)
          await get().flush()
        },
        discardFailed: () => set({ failed: [] }),
        clearLocal: () => set({ units: {}, pending: [], failed: [], ownerId: null }),
      }
    },
    {
      name: 'navmate.ownunit.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ units: s.units, pending: s.pending, failed: s.failed, ownerId: s.ownerId }),
    },
  ),
)
