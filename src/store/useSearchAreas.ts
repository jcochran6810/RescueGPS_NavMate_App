import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { mapOf, setAsideFor, takeUnsent } from '@/lib/accountStash'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { briefly } from '@/lib/opQueue'
import { useAuth } from '@/store/useAuth'
import { believed, changedNothing, isRefusal, refusalReason, Refused } from '@/lib/retry'
import {
  commandLkp,
  riverSegmentPatch,
  searchAreaRing,
  type RiverSegmentStatus,
  type IncidentLkpRow,
  type LatLon,
  type LkpHistoryRow,
  type SearchArea,
} from '@/lib/command'

/**
 * The search picture as command holds it (contract N8): the areas drawn on
 * the incident (`search_areas`) and the incident's current LKP — the
 * incident row's own `lkp_lat`/`lkp_lng`, which is what command moves, with
 * the newest `lkp_history` row as the fallback (`commandLkp`). Read-only —
 * the field has no business redrawing a search area — and cached per
 * incident so the picture stays on the chart once the signal has gone.
 */

export interface CommandLkp extends LatLon {
  time: string
  source: string | null
}

interface SearchAreaState {
  byIncident: Record<string, SearchArea[]>
  lkpByIncident: Record<string, CommandLkp | null>
  ownerId: string | null

  load: (incidentId: string) => Promise<void>
  /** Just the LKP — one row, cheap enough to re-read on a timer. */
  loadLkp: (incidentId: string) => Promise<void>
  subscribe: (incidentId: string) => () => void
  /** A crew's mark on a river segment (status, who, when — nothing else). */
  markSegment: (
    area: SearchArea,
    status: RiverSegmentStatus,
    report?: { at: string; reportId: string },
  ) => Promise<{ ok: boolean; queued?: boolean; reason?: string }>
  /** Marks made out of signal (or refused for now), sent by `flushMarks`. */
  pendingMarks: PendingMark[]
  /**
   * A mark that belongs to a search report waits until the report has gone:
   * command makes its own record of the segment from the mark, and the crew's
   * report, with how much was done, has to be there first (`marksWaitFor`).
   */
  flushMarks: () => Promise<void>
  /** Marks command's server would not take. */
  failedMarks: FailedMark[]
  /** When this phone's crew started searching each segment. */
  startedAt: Record<string, string>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

interface PendingMark {
  areaId: string
  incidentId: string
  /** What the segment was called then: command may have cut the water again since. */
  name?: string | null
  patch: Record<string, unknown>
  ownerId: string | null
  attempts: number
  /** The search report this mark belongs to (store/useSearchReports). */
  reportId?: string
}

interface FailedMark {
  mark: PendingMark
  reason: string
}

const MAX_MARK_ATTEMPTS = 3
/** Marks are being sent, and whether that was asked for again meanwhile. */
let marking = false
let markAgain = false
const NOT_YOURS = 'You are not on this search, or command removed the segment.'

/** Is this search report still on its way? Said by store/useSearchReports, which sends them. */
let reportWaiting: (reportId: string) => boolean = () => true
export function marksWaitFor(waiting: (reportId: string) => boolean): void {
  reportWaiting = waiting
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

const AREA_COLUMNS =
  'id, incident_id, name, area_type, polygon, coordinates, status, priority' as const
// River segment columns (RescueGPS NW4). A database without them answers
// 42703 (undefined column); the base columns are read instead.
const SEGMENT_COLUMNS =
  `${AREA_COLUMNS}, segment_number, along_start_m, along_end_m, poc, pod, source, searched_at, searched_by, deleted_at` as const

function upsertArea(list: SearchArea[], row: SearchArea): SearchArea[] {
  const i = list.findIndex((a) => a.id === row.id)
  if (i < 0) return [...list, row]
  const prev = list[i]
  const next = [...list]
  // A geography arrives as EWKB hex (read by `parsePolygon`); should a copy
  // ever be unreadable, keep the outline already read rather than erase it.
  next[i] =
    searchAreaRing(row) === null && searchAreaRing(prev) !== null
      ? { ...row, polygon: prev.polygon, coordinates: prev.coordinates }
      : row
  return next
}

/** Made by the person signed in, not by whoever used the phone before. */
export const isMyMark = (m: PendingMark): boolean => {
  const me = useAuth.getState().user?.id
  return !m.ownerId || !me || m.ownerId === me
}

/**
 * Command's areas with this crew's own marks on top, for as long as those are
 * on their way. `byIncident` itself is what the server has: a mark it does not
 * take leaves the segment as command knows it.
 */
export function withPendingMarks(list: SearchArea[], marks: PendingMark[], ownerId: string | null): SearchArea[] {
  const mine = new Map(marks.filter((m) => !m.ownerId || m.ownerId === ownerId).map((m) => [m.areaId, m.patch]))
  return mine.size === 0 ? list : list.map((a) => (mine.has(a.id) ? { ...a, ...mine.get(a.id) } : a))
}

export const useSearchAreas = create<SearchAreaState>()(
  persist(
    (set, get) => ({
      byIncident: {},
      lkpByIncident: {},
      ownerId: null,
      pendingMarks: [],
      failedMarks: [],
      startedAt: {},

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && get().ownerId && get().ownerId !== uid) {
          // Another account: since when it was searching is set aside under it.
          setAsideFor('searchareas', get().ownerId, { startedAt: get().startedAt })
          get().clearLocal()
        }
        if (uid) set({ ownerId: uid, startedAt: { ...mapOf<string>(takeUnsent('searchareas', uid), 'startedAt'), ...get().startedAt } })
        if (!online() || !(await signedInId())) return
        const full = await supabase
          .from('search_areas')
          .select(SEGMENT_COLUMNS)
          .eq('incident_id', incidentId)
        const { data, error } =
          full.error && (full.error as { code?: string }).code === '42703'
            ? await supabase.from('search_areas').select(AREA_COLUMNS).eq('incident_id', incidentId)
            : full
        if (error) console.warn('search areas load failed', errorMessage(error))
        else {
          set({
            byIncident: {
              ...get().byIncident,
              [incidentId]: (data ?? []) as SearchArea[],
            },
          })
        }
        await get().loadLkp(incidentId)
      },

      loadLkp: async (incidentId) => {
        if (!online() || !(await signedInId())) return
        // The incident row is command's LKP (`commandLkp`); the history is
        // only read for an incident whose row has none.
        const [row, history] = await Promise.all([
          supabase
            .from('incidents')
            .select('lkp_lat, lkp_lng, lkp_time, lkp_source, updated_at')
            .eq('id', incidentId)
            .maybeSingle(),
          supabase
            .from('lkp_history')
            .select('incident_id, lat, lng, time, source, confidence, created_at, deleted_at')
            .eq('incident_id', incidentId)
            .is('deleted_at', null)
            // Not by the time: one whose time is not known would hide the rest.
            .order('created_at', { ascending: false })
            .limit(50),
        ])
        if (row.error && history.error) {
          console.warn('lkp load failed', errorMessage(row.error))
          return
        }
        set({
          lkpByIncident: {
            ...get().lkpByIncident,
            [incidentId]: commandLkp(
              (row.data ?? null) as IncidentLkpRow | null,
              (history.data ?? []) as LkpHistoryRow[],
            ),
          },
        })
      },

      subscribe: (incidentId) => {
        const channel = supabase
          .channel(`navmate-areas-${incidentId}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'search_areas',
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
                      [incidentId]: list.filter((a) => a.id !== gone),
                    },
                  })
                }
                return
              }
              const row = payload.new as SearchArea
              if (!row?.id) return
              const known = list.some((a) => a.id === row.id)
              set({
                byIncident: { ...get().byIncident, [incidentId]: upsertArea(list, row) },
              })
              // A new area whose outline could not be read from the change:
              // read the table again rather than draw nothing.
              if (!known && searchAreaRing(row) === null) void get().load(incidentId)
            },
          )
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') void get().load(incidentId)
          })
        return () => void supabase.removeChannel(channel)
      },

      markSegment: async (area, status, report) => {
        const uid = await currentUserId()
        const at = report?.at ?? new Date().toISOString()
        const patch = riverSegmentPatch(status, uid, at)
        // Shown at once and kept on the phone; sent now or on the next sync
        // pass, so a mark made out of signal is never lost.
        const { [area.id]: started, ...others } = get().startedAt
        set({
          startedAt: status === 'in_progress' ? { ...others, [area.id]: started ?? at } : others,
          pendingMarks: [
            ...get().pendingMarks.filter((m) => m.areaId !== area.id),
            { areaId: area.id, incidentId: area.incident_id, name: area.name, patch, ownerId: uid, attempts: 0, ...(report ? { reportId: report.reportId } : {}) },
          ],
        })
        await briefly(get().flushMarks())
        const stillQueued = get().pendingMarks.some((m) => m.areaId === area.id)
        return { ok: true, queued: stillQueued }
      },

      flushMarks: async () => {
        if (get().pendingMarks.length === 0 || !online()) return
        if (marking) {
          markAgain = true
          return
        }
        marking = true
        try {
          do {
            markAgain = false
            const uid = await signedInId()
            if (!uid) return
            for (const m of get().pendingMarks) {
              // Only under the sign-in that made it.
              if (m.ownerId && m.ownerId !== uid) continue
              if (m.reportId && reportWaiting(m.reportId)) continue
              const { error, status } = await believed(
                async () => {
                  const answer = await supabase.from('search_areas').update(m.patch).eq('id', m.areaId).select('id')
                  return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
                },
                async () => (await signedInId()) === uid,
              )
              // By the mark itself: a newer one on the same segment stays.
              const change = (next: PendingMark[]) =>
                set({ pendingMarks: get().pendingMarks.flatMap((x) => (x === m ? next : [x])) })
              if (!error) {
                const list = get().byIncident[m.incidentId]
                if (list) {
                  set({
                    byIncident: {
                      ...get().byIncident,
                      [m.incidentId]: list.map((a) => (a.id === m.areaId ? { ...a, ...m.patch } : a)),
                    },
                  })
                }
                change([])
                set({ failedMarks: get().failedMarks.filter((f) => f.mark.areaId !== m.areaId) })
              } else if (!isRefusal(error, status)) {
                return
              } else if (!(error instanceof Refused) && m.attempts + 1 < MAX_MARK_ATTEMPTS) {
                change([{ ...m, attempts: m.attempts + 1 }])
              } else {
                change([])
                if (!get().pendingMarks.some((x) => x.areaId === m.areaId)) {
                  set({ failedMarks: [...get().failedMarks.filter((f) => f.mark.areaId !== m.areaId), { mark: m, reason: refusalReason(error) }] })
                }
                // What does command have there now?
                void get().load(m.incidentId)
              }
            }
          } while (markAgain)
        } finally {
          marking = false
        }
      },

      retryFailed: async (which = () => true) => {
        const back = get().failedMarks.filter((f) => isMyMark(f.mark) && which(f.reason))
        if (back.length === 0) return
        // A newer mark on the same segment stands.
        const waiting = get().pendingMarks
        set({
          failedMarks: get().failedMarks.filter((f) => !back.includes(f)),
          pendingMarks: [
            ...back.map((f) => ({ ...f.mark, attempts: 0 })).filter((m) => !waiting.some((w) => w.areaId === m.areaId)),
            ...waiting,
          ],
        })
        await get().flushMarks()
      },

      discardFailed: () => set({ failedMarks: get().failedMarks.filter((f) => !isMyMark(f.mark)) }),

      // Unsent marks are kept: each carries its owner and only goes under them.
      clearLocal: () => set({ byIncident: {}, lkpByIncident: {}, ownerId: null, startedAt: {} }),
    }),
    {
      name: 'navmate.searchareas.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        byIncident: s.byIncident,
        lkpByIncident: s.lkpByIncident,
        ownerId: s.ownerId,
        pendingMarks: s.pendingMarks,
        failedMarks: s.failedMarks,
        startedAt: s.startedAt,
      }),
    },
  ),
)
