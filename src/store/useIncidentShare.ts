import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { applyTrackRow, isMine, type UnitPosition } from '@/lib/command'
import { batteryPct } from '@/lib/battery'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { isIncidentGone, isRefusal, refusalReason } from '@/lib/retry'
import { useAssignments, withPendingStatus } from '@/store/useAssignments'
import { isUnsentIncident, useIncidents } from '@/store/useIncidents'
import { useSearchAreas, withPendingMarks } from '@/store/useSearchAreas'
import type { Fix, IncidentUnit } from '@/lib/types'

/**
 * What the units on one search can see of each other.
 *
 * Joining a search is only half of it — the half that matters on the water is
 * that everyone on it can see where everyone else is, where they have already
 * looked, and how fast they are closing on the datum. That is what this does,
 * in both directions: it publishes this boat's fixes to `asset_tracks` (the
 * command system's own telemetry table, so the dashboard sees them too), and
 * it reads back every other unit's latest position with the name they answer
 * to on the radio.
 *
 * **Positions are perishable, and that changes the offline rule.** Everything
 * else in NavMate queues offline and syncs later because a record of what was
 * observed is still true an hour afterwards. A live position is not: it is
 * only interesting while it is current. So this keeps a bounded buffer — the
 * track is the thing worth having later, and `recorded_at` carries the real
 * time, so a reconnect fills in the gap in the area-searched picture — but it
 * drops the oldest first rather than growing without limit, and nothing here
 * blocks a capture the way the waypoint queue deliberately does.
 *
 * **`client_id` is the idempotency key**, as it is everywhere the two systems
 * meet: a retry after a timeout that actually landed will not double up the
 * track.
 */

/** Seconds between published fixes. A boat at 20 kn moves ~150 m in 15 s. */
const PUBLISH_EVERY_S = 15
/**
 * How many unsent fixes to hold. At one per 15 s this is twelve hours — a
 * whole shift out of signal — before the oldest are dropped (~1 MB).
 */
const BUFFER_MAX = 2880

/** Positions in one request: small enough to get through on a poor link. */
const SEND_AT_ONCE = 100
/**
 * How often to ask where everyone else is when the live feed cannot be
 * trusted to say.
 *
 * Positions arrive over Realtime (`asset_tracks`, filtered to the incident);
 * this is the fallback for when the socket has dropped, or has gone quiet for
 * longer than this — which on a phone moving between cells is the same thing
 * without the error.
 */
export const UNITS_REFRESH_MS = 60_000
/** A unit that has not reported for this long is stale, and says so. */
export const UNIT_STALE_MS = 5 * 60_000

interface Queued {
  client_id: string
  /**
   * Who recorded the fix. Stamped when it is taken, not when it is sent: a
   * phone handed to another crew member before its buffer drained would
   * otherwise upload the first person's track as the second's. Optional only
   * for buffers written by an older build, which have no owner to check.
   */
  user_id?: string
  /** Null once command has removed the incident: the track itself is kept. */
  incident_id: string | null
  /**
   * The unit this fix belongs to (`resources.id`, contract C3). Null when the
   * unit is not registered yet — the server fills it from the crew row, and
   * the flush fills it from the cache once registration has answered.
   */
  asset_id?: string | null
  lat: number
  lng: number
  heading_deg: number | null
  speed_mps: number | null
  accuracy_m: number | null
  altitude_m: number | null
  recorded_at: string
  provider: string
  /** Left out when the phone does not say. */
  battery_pct?: number
  /** The search assignment being searched at this fix. */
  assignment_id?: string | null
  /**
   * Whether the crew had said "searching" when this was taken. Command counts
   * only that part of a track as searched water, never the run out or home.
   * Left out when the crew has said nothing: command may have set the unit to
   * "searching" itself, by radio, and "false" would overrule it.
   *
   * `estimate: 'poor'`: the receiver itself said this one is worse than the
   * crew's accuracy limit. `accuracy_m` says how bad.
   */
  extras?: { searching?: boolean; estimate?: 'poor' }
}

/**
 * What this crew is searching right now, from its own taps and its tasks.
 * True: it said so. False: it said it is under way or done. Null: it said nothing.
 */
export function searchingNow(
  incidentId: string,
  userId: string,
  unitId: string | null,
): { searching: boolean | null; assignmentId: string | null } {
  const { byIncident, pending } = useAssignments.getState()
  const mine = withPendingStatus(byIncident[incidentId] ?? [], pending).filter((a) => isMine(a, userId, unitId))
  const task = mine.find((a) => a.status === 'searching')
  if (task) return { searching: true, assignmentId: task.id }
  const { startedAt, byIncident: areas, pendingMarks } = useSearchAreas.getState()
  const segments = withPendingMarks(areas[incidentId] ?? [], pendingMarks, userId)
  // A segment somebody else has since finished, or command re-cut, is over.
  const onSegment = segments.some(
    (a) => startedAt[a.id] && a.status === 'in_progress' && !a.deleted_at,
  )
  if (onSegment) return { searching: true, assignmentId: null }
  const said =
    mine.some((a) => a.status !== 'assigned' && a.status !== 'cancelled') ||
    segments.some((a) => a.searched_by === userId)
  return { searching: said ? false : null, assignmentId: null }
}

interface ShareState {
  /** Fixes written but not yet accepted by the server. */
  queue: Queued[]
  units: IncidentUnit[]
  /**
   * This crew's unit id per incident, from `integ_register_unit`. Persisted:
   * it is what every fix, assignment and message to "my unit" is keyed on,
   * and a phone reopened offline still needs to know which unit it is.
   */
  unitIds: Record<string, string>
  /** The account those unit ids were issued to. Another sign-in on the same
   *  phone must not report its fixes as this crew's boat. */
  unitOwner: string | null
  /** True while the Realtime feed of other units is joined. */
  live: boolean
  /** When the feed last delivered a row (ms). */
  lastLiveAt: number
  sending: boolean
  lastPublishedAt: number
  lastError: string | null
  /** The newest of this crew's own positions the server has, per incident (ms). */
  sentUpTo: Record<string, number>
  /**
   * Incidents the server takes no positions for any more, and why (command
   * removed it). Its positions wait here and no longer hold back the others.
   */
  refused: Record<string, string>

  /** Offer a fix. Rate-limited, and a no-op without an incident. */
  publish: (fix: Fix, incidentId: string | null) => Promise<void>
  flush: () => Promise<void>
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  /** Read every other unit on the search. */
  refreshUnits: (incidentId: string) => Promise<void>
  /**
   * Register this crew as a unit on the incident (idempotent server-side).
   * Never throws and never blocks tracking — a failure leaves fixes going out
   * with a null asset_id for the server to backfill, and is retried later.
   */
  registerUnit: (incidentId: string, vesselId: string | null) => Promise<string | null>
  /** Follow the other units live. Returns the unsubscribe. */
  subscribeUnits: (incidentId: string) => () => void
  /** Forget the other units (off a search). This crew's own unsent fixes stay. */
  clearUnits: () => void
  /** Everything, own fixes included — for a sign-out. */
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

/**
 * The unit this person is on a search. Never the one of whoever used the phone
 * before: their tasks would read as this crew's, and this crew's SOS as theirs.
 */
export const ownUnitId = (
  s: Pick<ShareState, 'unitIds' | 'unitOwner'>,
  incidentId: string | null,
  userId: string | null,
): string | null => {
  const anothers = s.unitOwner !== null && userId !== null && s.unitOwner !== userId
  return incidentId && !anothers ? (s.unitIds[incidentId] ?? null) : null
}

export const useIncidentShare = create<ShareState>()(
  persist(
    (set, get) => ({
      queue: [],
      units: [],
      unitIds: {},
      unitOwner: null,
      live: false,
      lastLiveAt: 0,
      sending: false,
      lastPublishedAt: 0,
      lastError: null,
      sentUpTo: {},
      refused: {},

      publish: async (fix, incidentId) => {
        // Run on from the last course while the receiver is silent: good to
        // steer by for a moment, but nobody was seen there.
        if (!incidentId || fix.estimate === 'dead-reckoned') return
        const now = Date.now()
        if (now - get().lastPublishedAt < PUBLISH_EVERY_S * 1000) return

        const uid = await currentUserId()
        if (!uid) return

        const battery = await batteryPct()
        const recordedAt = new Date(fix.timestamp).toISOString()
        const unitId = ownUnitId(get(), incidentId, uid)
        const doing = searchingNow(incidentId, uid, unitId)
        const extras: Queued['extras'] = {
          ...(doing.searching === null ? {} : { searching: doing.searching }),
          ...(fix.estimate === 'poor' ? { estimate: 'poor' } : {}),
        }
        const row: Queued = {
          // Unique per user per fix, which is what makes a retry safe.
          client_id: `${uid}:${fix.timestamp}`,
          user_id: uid,
          incident_id: incidentId,
          asset_id: unitId,
          assignment_id: doing.assignmentId,
          lat: fix.lat,
          lng: fix.lon,
          heading_deg: fix.heading,
          speed_mps: fix.speed,
          accuracy_m: fix.accuracy,
          altitude_m: fix.altitude,
          recorded_at: recordedAt,
          provider: 'navmate',
          ...(battery === null ? {} : { battery_pct: battery }),
          ...(Object.keys(extras).length > 0 ? { extras } : {}),
        }

        // Oldest out first: a two-hour-old position is of no use to anyone
        // still looking, and the alternative is a queue that grows all shift.
        const queue = [...get().queue, row].slice(-BUFFER_MAX)
        set({ queue, lastPublishedAt: now })
        await get().flush()
      },

      flush: async () => {
        if (get().queue.length === 0 || !online() || get().sending) return
        try {
          set({ sending: true })
          const uid = await signedInId()
          if (!uid) return
          for (;;) {
            // Only this account's fixes: anyone else's would be refused by RLS
            // or, worse, be filed as ours. A search opened out of signal has
            // to be on the server before its track.
            const ready = get().queue.filter(
              (q) => (q.user_id ?? uid) === uid && !(`${q.incident_id}` in get().refused) && !isUnsentIncident(q.incident_id),
            )
            if (ready.length === 0) return
            // One incident at a time, so one that command removed stops only
            // its own positions. The search the crew is on now goes first, and
            // where the boat is now before where it was.
            const current = useIncidents.getState().currentIncidentId
            const incidentId = ready.some((q) => q.incident_id === current) ? current : ready[ready.length - 1].incident_id
            const batch = ready.filter((q) => q.incident_id === incidentId).slice(-SEND_AT_ONCE)
            const unitIds = get().unitOwner === uid ? get().unitIds : {}
            const { error, status } = await supabase
              .from('asset_tracks')
              .upsert(
                batch.map((q) => ({
                  ...q,
                  // A fix buffered before the unit was registered picks the id
                  // up here, so a backlog uploads already attributed.
                  asset_id: q.incident_id ? (q.asset_id ?? unitIds[q.incident_id] ?? null) : null,
                  user_id: uid,
                })),
                /*
                 * A fix that already landed (the answer was lost to a dropped
                 * signal, so it is still in the buffer) is skipped, never
                 * rewritten. `asset_tracks` has no UPDATE policy — a track
                 * point is a record, not a draft — so merging a duplicate is
                 * refused by RLS, and because the batch goes in one request
                 * that one refusal would hold back every fix behind it until
                 * the duplicate aged out of the buffer two hours later.
                 */
                { onConflict: 'client_id', ignoreDuplicates: true },
              )
            if (error) {
              set({ lastError: errorMessage(error) })
              // Held, not dropped: the next fix will try again. A position that
              // cannot be shared is not a reason to stop navigating by it.
              if (!isRefusal(error, status) || incidentId === null) return
              if (isIncidentGone(error)) {
                // Command removed the search. What the database does with the
                // track it already has: kept, without the incident.
                set({
                  queue: get().queue.map((q) => (q.incident_id === incidentId ? { ...q, incident_id: null } : q)),
                })
              } else {
                set({ refused: { ...get().refused, [incidentId]: refusalReason(error) } })
              }
              // Is the crew still on it? If not they are told, and stop reporting to it.
              void useIncidents.getState().refresh(incidentId)
              continue
            }
            // Only what was sent leaves the buffer — a fix recorded while this
            // was in flight is still waiting afterwards.
            const sent = new Set(batch.map((q) => q.client_id))
            const seen = get().sentUpTo
            set({
              queue: get().queue.filter((q) => !sent.has(q.client_id)),
              sentUpTo: incidentId
                ? { ...seen, [incidentId]: Math.max(seen[incidentId] ?? 0, ...batch.map((q) => Date.parse(q.recorded_at) || 0)) }
                : seen,
              lastError: null,
            })
          }
        } finally {
          set({ sending: false })
        }
      },

      retryFailed: async (which = () => true) => {
        const left = Object.entries(get().refused).filter(([, reason]) => !which(reason))
        if (left.length === Object.keys(get().refused).length) return
        set({ refused: Object.fromEntries(left) })
        await get().flush()
      },

      discardFailed: () =>
        set({ queue: get().queue.filter((q) => !(`${q.incident_id}` in get().refused)), refused: {} }),

      refreshUnits: async (incidentId) => {
        if (!online()) return
        const { data, error } = await supabase.rpc('navmate_incident_units', {
          p_incident_id: incidentId,
        })
        if (error) {
          console.warn('units failed', errorMessage(error))
          return
        }
        const uid = await currentUserId()
        // This boat is already drawn, from its own live fix, and drawing it
        // twice — once live, once several seconds behind — reads as two boats.
        set({ units: ((data ?? []) as IncidentUnit[]).filter((u) => u.user_id !== uid) })
      },

      registerUnit: async (incidentId, vesselId) => {
        const uid = await currentUserId()
        if (!uid) return null
        if (get().unitOwner !== uid) set({ unitIds: {}, unitOwner: uid })
        if (!online() || !(await signedInId())) return get().unitIds[incidentId] ?? null
        const { data, error } = await supabase.rpc('integ_register_unit', {
          p_incident_id: incidentId,
          p_vessel_id: vesselId,
        })
        if (error || typeof data !== 'string') {
          // Not a participant yet (an incident opened offline that has not
          // synced), or the boat is still in the queue. Retried later.
          console.warn('unit registration failed', errorMessage(error))
          return get().unitIds[incidentId] ?? null
        }
        set({ unitIds: { ...get().unitIds, [incidentId]: data } })
        // Anything buffered before this answer goes out attributed.
        void get().flush()
        return data
      },

      subscribeUnits: (incidentId) => {
        let uid: string | null = null
        void currentUserId().then((id) => {
          uid = id
        })
        const channel = supabase
          .channel(`navmate-units-${incidentId}`)
          .on(
            'postgres_changes',
            {
              // An upsert that lands on an existing client_id arrives as an
              // UPDATE; either way the row is a position.
              event: '*',
              schema: 'public',
              table: 'asset_tracks',
              filter: `incident_id=eq.${incidentId}`,
            },
            (payload) => {
              const row = payload.new as Partial<UnitPosition>
              if (!row?.user_id || row.lat == null || row.lng == null) return
              if (row.user_id === uid) return
              set({ lastLiveAt: Date.now() })
              const next = applyTrackRow(get().units, row as UnitPosition)
              // A unit not on the list yet: the row has no name on it, so
              // ask who it is rather than draw a nameless boat.
              if (next === null) void get().refreshUnits(incidentId)
              else if (next !== get().units) set({ units: next })
            },
          )
          .subscribe((status) => {
            const live = status === 'SUBSCRIBED'
            set({ live })
            // Joining (or rejoining after a drop) may have missed rows.
            if (live) void get().refreshUnits(incidentId)
          })
        return () => {
          set({ live: false })
          void supabase.removeChannel(channel)
        }
      },

      clearUnits: () => set({ units: [], live: false }),

      clearLocal: () => set({ queue: [], units: [], lastError: null, sentUpTo: {}, refused: {} }),
    }),
    {
      name: 'navmate.share.v1',
      storage: createJSONStorage(() => phoneStorage),
      // The buffer survives a reload, because the phone being closed is
      // exactly when the gap in the shared track would otherwise appear.
      // Other units' positions do not: they are stale the moment the app is
      // not running, and a restored one would draw a boat that has moved.
      partialize: (s) => ({
        queue: s.queue,
        unitIds: s.unitIds,
        unitOwner: s.unitOwner,
        sentUpTo: s.sentUpTo,
        refused: s.refused,
      }),
    },
  ),
)

/** A position waiting this long is one command does not see. */
export const NOT_REACHING_MS = 2 * 60_000

/** True when this boat's newer positions on the incident are not getting to command. */
export function isNotReaching(
  s: Pick<ShareState, 'queue' | 'sentUpTo'>,
  incidentId: string,
  now: number,
): boolean {
  const seen = s.sentUpTo[incidentId] ?? 0
  return s.queue.some((q) => {
    const at = Date.parse(q.recorded_at)
    return q.incident_id === incidentId && at > seen && now - at > NOT_REACHING_MS
  })
}

/** Radio name first — it is what a crew is called on this search. */
export function unitName(u: { call_sign: string | null; full_name: string | null }): string {
  return u.call_sign?.trim() || u.full_name?.trim() || 'Unit'
}
