import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { signedInId } from '@/lib/currentUser'
import { supabase, errorMessage } from '@/lib/supabase'
import { isRefusal } from '@/lib/retry'
import { newId } from '@/lib/newId'
import {
  seenKey,
  isOldPosition,
  sosCancelRows,
  sosPositionRow,
  sosRows,
  type SosEntry,
  type SosEvent,
  type SosOut,
  type SosPosition,
} from '@/lib/sos'
import { isFieldCreated } from '@/lib/incident'
import type { Fix, Incident } from '@/lib/types'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useIncidentShare } from '@/store/useIncidentShare'
import { useTeams } from '@/store/useTeams'
import { useTracker } from '@/store/useTracker'

/**
 * This phone's SOS, and the ones other crews on the search have sent.
 *
 * It has its own queue and its own clock, apart from the app's sync pass: that
 * pass sends incidents, photographs and tracks one after another, and an SOS
 * waits for none of them. It is written to the phone before anything else
 * happens, tried every few seconds until the database has it, and never
 * dropped, whatever the answer was.
 */

/** How often an unsent SOS is tried again. */
export const SOS_RETRY_MS = 5_000
/** How often a sent one is checked for an answer from command. */
const ANSWER_MS = 10_000
const ANSWER_FOR_MS = 12 * 3600_000
/** One try. A request on a weak signal can otherwise hang for minutes. */
const TRY_MS = 10_000
/** How long to wait for the GPS before going without a (fresh) position. */
const FIX_WAIT_MS = 8_000
const FRESH_FIX_MS = 30_000
/** The first of these is the one on screen; older ones are history. */
const KEEP = 20
/** The message to the person in charge is refused until this crew is on the search, which can take minutes. */
const MESSAGE_TRIES = 120
/** For this long after a search was closed, an SOS still goes to whoever ran it. */
const ENDED_MS = 24 * 3600_000

interface SosState {
  entries: SosEntry[]
  outbox: SosOut[]
  /** Other crews' SOS and cancellations, by incident. Not kept on the phone. */
  others: Record<string, SosEvent[]>
  /** Alarms this person has put away on this phone: when, by alarm. */
  seen: Record<string, string>

  raise: () => Promise<SosEntry | null>
  cancel: (id: string) => Promise<void>
  hide: (id: string) => void
  flush: () => Promise<void>
  checkAnswers: () => Promise<void>
  markSeen: (userId: string | null, key: string) => void
  loadOthers: (incidentId: string) => Promise<void>
  subscribeOthers: (incidentId: string) => () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

const COLUMNS =
  'id, client_id, user_id, asset_id, incident_id, event_type, description, lat, lng, extras, recorded_at' as const

/** An SOS, what follows it (a position, a false alarm), and what other crews find (lib/alerts). */
const FOLLOWED = ['sos', 'status_update', 'clue_found', 'subject_found']

const receivedMs = (f: Fix) => f.receivedAt ?? f.timestamp

function toPosition(f: Fix | null): SosPosition | null {
  return f
    ? { lat: f.lat, lon: f.lon, accuracyM: f.accuracy, at: new Date(receivedMs(f)).toISOString() }
    : null
}

/** The search this SOS belongs to: the one that is open, else the one that has just ended. */
export function sosSearch(): { incident: Incident; ended: boolean } | null {
  const teamId = useTeams.getState().activeTeamId
  const { activeIncident, visible, currentIncidentId, ownerId } = useIncidents.getState()
  const open = activeIncident(teamId)
  if (open) return { incident: open, ended: false }
  const last = visible()
    .filter((i) =>
      i.id === currentIncidentId || (teamId ? i.team_id === teamId : i.created_by === ownerId && isFieldCreated(i)))
    .filter((i) => Date.now() - Date.parse(i.ended_at ?? i.updated_at) < ENDED_MS)
    .sort((a, b) => Date.parse(b.ended_at ?? b.updated_at) - Date.parse(a.ended_at ?? a.updated_at))[0]
  return last ? { incident: last, ended: true } : null
}

const wait = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms))

/** The search a refused row was tied to is not on the server (yet, or any more). */
const isIncidentMissing = (error: unknown) =>
  String((error as { code?: unknown } | null)?.code ?? '') === '23503'

/** Write one row, giving up on the try (never on the row) after a while. */
async function write(o: SosOut): Promise<unknown> {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), TRY_MS)
  try {
    const { error } = await supabase
      .from(o.table)
      .upsert(o.row, { onConflict: 'client_id', ignoreDuplicates: true })
      .abortSignal(stop.signal)
    return error
  } catch (e) {
    return e ?? new Error('no answer')
  } finally {
    clearTimeout(timer)
  }
}

let timer: ReturnType<typeof setInterval> | null = null
let running: Promise<void> | null = null
let again = false
let askingFix = false
let lastAnswerCheck = 0

export const useSos = create<SosState>()(
  persist(
    (set, get) => {
      const patch = (id: string, p: Partial<SosEntry>) =>
        set({ entries: get().entries.map((e) => (e.id === id ? { ...e, ...p } : e)) })

      /** Tries again, looks for a late position and for command's answer, while there is a reason to. */
      const tick = () => {
        const { entries, outbox } = get()
        const now = Date.now()
        const waitingAnswer = entries.filter(
          (e) => e.sentAt && !e.confirmed && !e.cancelledAt && now - Date.parse(e.at) < ANSWER_FOR_MS,
        )
        if (outbox.length === 0 && waitingAnswer.length === 0) {
          if (timer) clearInterval(timer)
          timer = null
          return
        }
        followWithPosition(waitingAnswer)
        if (get().outbox.length > 0) void get().flush()
        if (waitingAnswer.length > 0 && Math.abs(now - lastAnswerCheck) >= ANSWER_MS) void get().checkAnswers()
      }

      const keepTrying = () => {
        if (!timer) timer = setInterval(tick, SOS_RETRY_MS)
      }

      /** An SOS that went out with no position, or an old one, gets the position as soon as there is one. */
      const followWithPosition = (sent: SosEntry[]) => {
        const need = sent.filter((e) => !e.positionFollowed && (!e.position || isOldPosition(e.position, e.at)))
        if (need.length === 0) return
        const fix = useTracker.getState().fix
        if (!fix || Date.now() - receivedMs(fix) > FRESH_FIX_MS) {
          if (!askingFix) {
            askingFix = true
            void useTracker.getState().once().finally(() => {
              askingFix = false
            })
          }
          return
        }
        for (const e of need) {
          const now = { ...e, position: toPosition(fix), positionFollowed: true }
          patch(e.id, { position: now.position, positionFollowed: true })
          set({ outbox: [...get().outbox, sosPositionRow(now, newId(), new Date().toISOString())] })
        }
      }

      const sendAll = async () => {
        const uid = await signedInId()
        if (!uid) return
        const now = Date.now()
        const due = get().outbox.filter((o) => {
          const e = get().entries.find((x) => x.id === o.sosId)
          return e && e.userId === uid && (o.what !== 'sos' && o.what !== 'message' ? true : e.holdUntil <= now)
        })
        // Together, not one after another: the message must not wait for the
        // alarm to time out, nor the other way round.
        await Promise.all(due.map((o) => sendOne(o)))
      }

      const sendOne = async (o: SosOut) => {
        const key = o.row.client_id
        const change = (f: (x: SosOut) => SosOut | null) =>
          set({
            outbox: get().outbox.flatMap((x) => {
              if (x.row.client_id !== key) return [x]
              const next = f(x)
              return next ? [next] : []
            }),
          })
        let error = await write(o)
        if (o.table === 'field_events' && o.row.incident_id && isIncidentMissing(error)) {
          // Opened out of signal and not on the server yet. The alarm does not
          // wait for it: it goes without, and says which search it was.
          const alone = {
            ...o,
            row: {
              ...o.row,
              incident_id: null,
              extras: { ...(o.row.extras as object), incident_id: o.row.incident_id },
            },
          }
          error = await write(alone)
          if (!error) patch(o.sosId, { detached: true })
        }
        if (!error) {
          change(() => null)
          if (o.what === 'sos') patch(o.sosId, { sentAt: new Date().toISOString() })
          return
        }
        console.warn('SOS not accepted', o.what, errorMessage(error))
        // Only the extra message may be given up, and only when the database
        // refused it: the alarm itself is tried for as long as it takes.
        const refused = isRefusal(error)
        const giveUp = refused && o.table === 'field_messages' && o.tries + 1 >= MESSAGE_TRIES
        change((x) => (giveUp ? null : { ...x, tries: x.tries + 1 }))
        if (giveUp && o.what === 'message') patch(o.sosId, { messageRefused: true })
      }

      return {
        entries: [],
        outbox: [],
        others: {},
        seen: {},

        raise: async () => {
          const uid = useAuth.getState().user?.id
          if (!uid) return null
          const search = sosSearch()
          const incident = search?.incident
          const now = Date.now()
          const had = useTracker.getState().fix
          const fresh = !!had && now - receivedMs(had) <= FRESH_FIX_MS
          const entry: SosEntry = {
            id: newId(),
            userId: uid,
            incidentId: incident?.id ?? null,
            incidentLabel: incident?.incident_number ?? null,
            ended: search?.ended ?? false,
            unitId: incident ? (useIncidentShare.getState().unitIds[incident.id] ?? null) : null,
            icId: incident?.current_ic_id && incident.current_ic_id !== uid ? incident.current_ic_id : null,
            at: new Date(now).toISOString(),
            position: toPosition(had),
            holdUntil: fresh ? 0 : now + FIX_WAIT_MS,
            sentAt: null,
            detached: false,
            positionFollowed: false,
            confirmed: null,
            cancelledAt: null,
            hidden: false,
          }
          // On the phone first: from here on it survives the app being closed.
          set({
            entries: [entry, ...get().entries].slice(0, KEEP),
            outbox: [...get().outbox, ...sosRows(entry)],
          })
          lastAnswerCheck = 0
          keepTrying()
          if (!fresh) {
            const got = await Promise.race([useTracker.getState().once(), wait(FIX_WAIT_MS)])
            const now2 = get().entries.find((e) => e.id === entry.id)
            // Taken back while the GPS was still looking.
            if (!now2 || now2.cancelledAt) return now2 ?? null
            const next = { ...now2, position: toPosition(got) ?? now2.position, holdUntil: 0 }
            patch(entry.id, { position: next.position, holdUntil: 0 })
            if (get().outbox.some((o) => o.sosId === entry.id && o.what === 'sos')) {
              set({ outbox: [...get().outbox.filter((o) => o.sosId !== entry.id), ...sosRows(next)] })
            }
          }
          await get().flush()
          return get().entries.find((e) => e.id === entry.id) ?? null
        },

        cancel: async (id) => {
          const e = get().entries.find((x) => x.id === id)
          if (!e || e.cancelledAt) return
          const mine = get().outbox.filter((o) => o.sosId === id)
          const rest = get().outbox.filter((o) => o.sosId !== id)
          const untold = !e.sentAt && mine.every((o) => o.tries === 0) && !running
          if (untold) {
            // Never left the phone, so there is nothing to take back.
            set({ entries: get().entries.filter((x) => x.id !== id), outbox: rest })
            return
          }
          const at = new Date().toISOString()
          patch(id, { cancelledAt: at, hidden: false })
          set({ outbox: [...rest, ...sosCancelRows({ ...e, cancelledAt: at }, newId(), at)] })
          keepTrying()
          await get().flush()
        },

        hide: (id) => patch(id, { hidden: true }),

        flush: () => {
          if (get().outbox.length === 0) return Promise.resolve()
          keepTrying()
          if (!online()) return Promise.resolve()
          if (running) {
            again = true
            return running
          }
          running = (async () => {
            do {
              again = false
              await sendAll()
            } while (again)
          })()
            .catch((e: unknown) => console.warn('SOS try failed', errorMessage(e)))
            .finally(() => {
              running = null
            })
          return running
        },

        checkAnswers: async () => {
          if (!online()) return
          lastAnswerCheck = Date.now()
          const open = get().entries.filter((e) => e.sentAt && !e.confirmed && !e.cancelledAt && e.incidentId)
          for (const e of open) {
            // Confirmed on a command screen (kept once for the whole search) …
            const ack = await supabase
              .from('incident_shared_state')
              .select('value')
              .eq('incident_id', e.incidentId)
              .eq('key', `sos_ack:${e.id}`)
              .maybeSingle()
            const v = (ack.data?.value ?? null) as { by_name?: unknown; at?: unknown } | null
            if (v) {
              patch(e.id, {
                confirmed: {
                  by: typeof v.by_name === 'string' ? v.by_name : null,
                  at: typeof v.at === 'string' ? v.at : new Date().toISOString(),
                },
              })
              continue
            }
            // … or the person running the search has read the message with it.
            const read = await supabase
              .from('field_messages')
              .select('read_at')
              .eq('client_id', `sos:${e.id}`)
              .maybeSingle()
            const at = (read.data as { read_at?: string | null } | null)?.read_at
            if (at) patch(e.id, { confirmed: { by: null, at } })
          }
        },

        markSeen: (userId, key) => {
          const seen = { ...get().seen, [seenKey(userId, key)]: new Date().toISOString() }
          const keys = Object.keys(seen)
          for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete seen[k]
          set({ seen })
        },

        loadOthers: async (incidentId) => {
          // Read as nobody, another crew's SOS would leave the screen.
          if (!online() || !(await signedInId())) return
          const { data, error } = await supabase
            .from('field_events')
            .select(COLUMNS)
            .eq('incident_id', incidentId)
            .in('event_type', FOLLOWED)
            .order('recorded_at', { ascending: false })
            .limit(100)
          if (error) {
            console.warn('loading SOS failed', errorMessage(error))
            return
          }
          set({ others: { ...get().others, [incidentId]: (data ?? []) as SosEvent[] } })
        },

        subscribeOthers: (incidentId) => {
          const channel = supabase
            .channel(`navmate-sos-${incidentId}`)
            .on(
              'postgres_changes',
              { event: 'INSERT', schema: 'public', table: 'field_events', filter: `incident_id=eq.${incidentId}` },
              (payload) => {
                const row = payload.new as SosEvent
                if (!FOLLOWED.includes(row?.event_type)) return
                const list = (get().others[incidentId] ?? []).filter((e) => e.id !== row.id)
                set({ others: { ...get().others, [incidentId]: [row, ...list] } })
              },
            )
            .subscribe((status) => {
              if (status === 'SUBSCRIBED') void get().loadOthers(incidentId)
            })
          return () => void supabase.removeChannel(channel)
        },
      }
    },
    {
      name: 'navmate.sos.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ entries: s.entries, outbox: s.outbox, seen: s.seen }),
    },
  ),
)

/** The SOS the banner is about: this person's newest, unless it was put away. */
export function currentSos(entries: SosEntry[], userId: string | null): SosEntry | null {
  const e = entries.find((x) => x.userId === userId)
  return e && !e.hidden ? e : null
}
