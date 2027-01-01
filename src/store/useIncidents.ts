import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { useAlerts } from '@/store/useAlerts'
import { useAuth } from '@/store/useAuth'
import { useTeams } from '@/store/useTeams'
import { briefly, drain, putBack, thrownAway, type FailedOp as QueuedFailure } from '@/lib/opQueue'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { changedNothing, Refused } from '@/lib/retry'
import {
  closePatch,
  incidentScopeFilter,
  isFieldCreated,
  newIncidentNumber,
  normalizeIncident,
  type CloseChoice,
} from '@/lib/incident'
import { ANSWER_COLUMNS, AROUND_COLUMNS, mergeDetails, splitPatch, withAround, withMore, withPatch } from '@/lib/wizard/incidentRow'
import type { Patch } from '@/lib/wizard/answers'
import type {
  Incident,
  IncidentStatus,
  IncidentMember,
  JoinableIncident,
  JoinResult,
  NewIncident,
} from '@/lib/types'

/**
 * Incidents, offline-first — the same queue discipline as waypoints and SAR
 * records, for the same reason: the unit opening a search is very often the
 * one outside coverage, and opening must always succeed locally. The three
 * safeguards carry over: ops appended mid-flush survive, a permanently
 * refused op is set aside after bounded retries, and a queue is never
 * replayed under a different account.
 *
 * NavMate writes the RescueGPS command system's own `incidents` table, which
 * it shares on this database. That is the point: the command dashboard
 * subscribes to it in order to "detect new incidents from other users (e.g.
 * field app)", and until this was merged that subscription could never fire.
 * Opening an incident here now shows up there live, and their trigger makes
 * the crew member a participant and initial IC on the way through.
 *
 * Two consequences worth knowing:
 *
 * 1. The load lists this crew's own field incidents and their teams' — said
 *    explicitly, because RLS lets every signed-in user read every incident
 *    here — and a command incident only once it has been joined. NavMate
 *    sets `client_id` to the incident's own id; the command wizard has used
 *    `client_id` as its save key since 2026-09-30, so "has a client_id" no
 *    longer means "opened in the field" (`isFieldCreated` in lib/incident).
 * 2. The columns are named explicitly rather than `select('*')`. That table
 *    has ~50 columns including `incident_password` and
 *    `incident_password_hash`, and this cache is persisted to localStorage on
 *    every crew phone. A star select would put a password hash there.
 */

type PendingOp = (
  | { kind: 'create'; incident: Incident }
  /** Columns, and answers in `details` as `details.key` (lib/wizard/incidentRow). */
  | { kind: 'update'; id: string; patch: Partial<Incident> & Patch }
) & { attempts?: number }

type FailedOp = QueuedFailure<PendingOp>

interface Leaving {
  id: string
  userId: string
  /** Sync passes it has let the rest go first. */
  waited: number
}
/** About five minutes of passes. After that the crew leaves without what cannot be sent. */
const LET_WORK_GO_FIRST = 15

/** An empty list means "none are running" only when `error` is null. */
export interface JoinableAnswer {
  rows: JoinableIncident[]
  error: 'offline' | 'failed' | null
}

interface IncidentState {
  cache: Incident[]
  pending: PendingOp[]
  failed: FailedOp[]
  loading: boolean
  syncing: boolean
  ownerId: string | null
  /**
   * The search this crew is on, when it is not simply the newest one they
   * opened themselves.
   *
   * A joined incident may belong to another team, or to no team at all if the
   * command system opened it, so the team-scoped rule below would never find
   * it. Persisted, because the crew is still on that search after the app is
   * closed and re-opened — which on a phone happens constantly.
   */
  currentIncidentId: string | null
  /** The search this phone was last on, joined or their team's. */
  lastSearchId: string | null
  /**
   * Searches a crew has left without command knowing yet, each under the
   * sign-in that left. It stays put when somebody else signs in: only they
   * can say it.
   */
  leaving: Leaving[]

  /** Cache merged with the queue — what the UI renders. Newest first. */
  visible: () => Incident[]
  /** The search currently being run in a scope: newest active/suspended. */
  activeIncident: (teamId: string | null) => Incident | null
  /**
   * The search this crew was on is over. They are on none until they say
   * which of the others, already running, is theirs now.
   */
  searchEnded: (teamId: string | null) => { over: Incident; others: Incident[] } | null
  goOnWith: (id: string) => void
  /** Told whenever the search this phone is on changes. */
  noteOn: (incident: Incident | null) => void
  pendingCount: () => number

  load: () => Promise<void>
  flush: () => Promise<void>
  openIncident: (input: NewIncident) => Promise<Incident | null>
  updateIncident: (id: string, patch: Partial<Incident> & Patch) => Promise<void>
  /** Close with an outcome (status closed) or cancel (status cancelled). */
  closeIncident: (id: string, choice: CloseChoice) => Promise<void>
  /** `which` picks by reason; without it, all of them. */
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void

  /** Searches that are running right now and can be asked to join. Online. */
  listJoinable: () => Promise<JoinableAnswer>
  /** Ask to join one. Never throws on a refusal — the refusal is the answer. */
  joinIncident: (id: string, password?: string) => Promise<JoinResult>
  /** False: command does not know yet. It is told with a later sync pass. */
  leaveIncident: (id: string) => Promise<boolean>
  /**
   * Tell command which searches this crew has left. `workWaits`: something
   * this phone holds has not gone yet, and would be refused afterwards.
   */
  sendLeaving: (workWaits: boolean) => Promise<void>
  /** Who else is on it. Empty when offline or not a participant. */
  roster: (id: string) => Promise<IncidentMember[]>
  /** Protect an incident with a word, or clear it. Creator or IC only. */
  setIncidentPassword: (id: string, password: string | null) => Promise<string>
  /**
   * Put this crew on the team search it is working (see `ensureParticipant`
   * below). True once they are on it; never throws.
   */
  ensureParticipant: (id: string) => Promise<boolean>
  /** Re-read one incident — command may have closed it or moved its LKP. */
  refresh: (id: string) => Promise<void>
  /** Follow one incident's row live. Returns the unsubscribe. */
  subscribeIncident: (id: string) => () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

let memo: {
  cache: Incident[]
  failed: FailedOp[]
  pending: PendingOp[]
  result: Incident[]
} | null = null

function applyOps(cache: Incident[], ops: PendingOp[]): Incident[] {
  const byId = new Map(cache.map((r) => [r.id, r]))
  for (const op of ops) {
    if (op.kind === 'create') byId.set(op.incident.id, op.incident)
    else {
      const existing = byId.get(op.id)
      if (existing) byId.set(op.id, withPatch(existing, op.patch))
    }
  }
  return [...byId.values()].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  )
}

function merge(
  cache: Incident[],
  failed: FailedOp[],
  pending: PendingOp[],
): Incident[] {
  if (
    memo &&
    memo.cache === cache &&
    memo.failed === failed &&
    memo.pending === pending
  ) {
    return memo.result
  }
  const result = applyOps(cache, [...failed.map((f) => f.op), ...pending])
  memo = { cache, failed, pending, result }
  return result
}

const NONE: Incident[] = []

/**
 * What is stored here is somebody else's: the phone has just been handed over
 * and `load` has not put it away yet. Without this the new person was on the
 * last one's search for a moment, was told its news and reported to it.
 */
function isAnothers(ownerId: string | null): boolean {
  const here = useAuth.getState().user?.id
  return !!ownerId && !!here && here !== ownerId
}

let flushSeq = 0

const isLeaving = (l: Leaving, id: string, userId: string | null | undefined) => l.id === id && l.userId === userId

/** On that search again: it is not left after all. */
export function stayOn(id: string): void {
  const { leaving, ownerId } = useIncidents.getState()
  const me = useAuth.getState().user?.id ?? ownerId
  if (leaving.some((l) => isLeaving(l, id, me))) useIncidents.setState({ leaving: leaving.filter((l) => !isLeaving(l, id, me)) })
}

/** One at a time, and never across a join: the server goes by what comes last. */
let telling: Promise<void> = Promise.resolve()
function tellLeft(l: Leaving): Promise<void> {
  telling = telling.then(async () => {
    if (!useIncidents.getState().leaving.includes(l) || (await signedInId()) !== l.userId) return
    const { error } = await supabase.rpc('navmate_leave_incident', { p_incident_id: l.id })
    if (error) console.warn('leave failed', errorMessage(error))
    else useIncidents.setState((s) => ({ leaving: s.leaving.filter((x) => x !== l) }))
  }).catch((e: unknown) => console.warn('leave failed', errorMessage(e)))
  return telling
}

/**
 * Searches this account is known to be on, keyed `${uid}:${incidentId}`, so
 * the join below is asked once per search rather than on every render and
 * every minute. A refusal or a failure is not remembered: it is asked again.
 */
const onSearch = new Map<string, Promise<boolean>>()

/**
 * The columns NavMate reads back. Explicit, not `*`: the shared `incidents`
 * table carries the command system's `incident_password_hash` among ~50
 * columns, and this result is cached in localStorage.
 */
const INCIDENT_COLUMNS =
  'id, client_id, team_id, incident_number, incident_type, incident_name, urgency_level, status, lkp_lat, lkp_lng, lkp_time, lkp_source, incident_time, time_last_alive, summary, outcome, outcome_time, ended_at, created_by, current_ic_id, created_at, updated_at' as const

/** The list: with how far around its position each search is, so that a similar one can be told (lib/wizard/similar). */
const LISTED = `${INCIDENT_COLUMNS}, ${AROUND_COLUMNS}`

/** One search, with everything that was answered about it (lib/wizard/incidentRow). */
const ONE_INCIDENT = `${INCIDENT_COLUMNS}, ${ANSWER_COLUMNS}`

/**
 * Columns the new-incident wizard may add to a create (the command system's
 * wizard columns, lib/wizard/rows.ts). Anything else in a wizard row is
 * dropped here, so a typo can never reach a column this app does not own.
 */
const WIZARD_ROW_COLUMNS = [
  'incident_sub_type', 'incident_time_estimated', 'time_last_alive_estimated',
  'activity_at_incident', 'possibly_injured', 'lkp_is_exact', 'lkp_confidence',
  'witness_name', 'witness_phone', 'details', 'reporter_name', 'reporter_phone',
  'reporter_relation', 'vessel_name', 'vessel_type', 'vessel_length', 'vessel_color',
  'vessel_registration',
] as const

/** The row columns sent to the server (never updated_at — a trigger owns it). */
function toRow(r: Incident) {
  const {
    id, client_id, team_id, incident_number, incident_type, incident_name,
    urgency_level, status, lkp_lat, lkp_lng, lkp_time, lkp_source,
    incident_time, time_last_alive, summary, created_by,
  } = normalizeIncident(r)
  const extra: Record<string, unknown> = {}
  if (r.wizard_row) {
    for (const k of WIZARD_ROW_COLUMNS) {
      if (r.wizard_row[k] !== undefined) extra[k] = r.wizard_row[k]
    }
  }
  return {
    ...extra,
    id, client_id, team_id, incident_number, incident_type, incident_name,
    urgency_level, status, lkp_lat, lkp_lng, lkp_time, lkp_source,
    incident_time, time_last_alive, summary, created_by,
  }
}

const rowOf = (op: PendingOp) => (op.kind === 'create' ? op.incident.id : op.id)

const NOT_YOURS = 'Command runs this search, so this phone cannot change it. The change is on this phone only.'

/**
 * The answers in `details` are one column, shared with command: read, changed
 * and written back in one go, and again when somebody else wrote in between.
 * Nothing read here is kept: it has the phone numbers in it too.
 */
async function sendDetails(id: string, columns: Record<string, unknown>, change: Record<string, unknown>) {
  for (let attempt = 0; ; attempt++) {
    const now = await supabase.from('incidents').select('details, updated_at').eq('id', id).maybeSingle()
    if (now.error) return { error: now.error, status: now.status }
    const row = now.data as { details: Record<string, unknown> | null; updated_at: string } | null
    if (!row) return { error: new Refused(NOT_YOURS), status: 200 }
    const answer = await supabase
      .from('incidents')
      .update({ ...columns, details: mergeDetails(row.details ?? {}, change) })
      .eq('id', id)
      .eq('updated_at', row.updated_at)
      .select('id')
    const nothing = changedNothing(answer, NOT_YOURS)
    if (!nothing || attempt >= 2) return { error: nothing ?? answer.error, status: answer.status }
  }
}

async function send(op: PendingOp) {
  // A retry whose first answer was lost must not write over the incident:
  // command may have moved the position or closed it since.
  if (op.kind === 'create') return supabase.from('incidents').upsert(toRow(op.incident), { onConflict: 'id', ignoreDuplicates: true })
  const { columns, details } = splitPatch(op.patch)
  if (details) return sendDetails(op.id, columns, details)
  const answer = await supabase.from('incidents').update(columns).eq('id', op.id).select('id')
  return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
}

async function readBack(id: string): Promise<void> {
  const seqBefore = flushSeq
  const { data, error } = await supabase.from('incidents').select(ONE_INCIDENT).eq('id', id).maybeSingle()
  if (error || !data) return
  // A change landed while this was on its way: what came back is older.
  if (flushSeq !== seqBefore) return readBack(id)
  const row = normalizeIncident(withMore(data as unknown as Record<string, unknown>))
  const { cache } = useIncidents.getState()
  if (cache.some((r) => r.id === id)) useIncidents.setState({ cache: cache.map((r) => (r.id === id ? row : r)) })
}

/**
 * Opened on this phone and not on the server yet, or refused by it. Whatever
 * belongs to it waits: sent before it, it is refused.
 */
export function isUnsentIncident(id: string | null | undefined): boolean {
  if (!id) return false
  const { pending, failed } = useIncidents.getState()
  return (
    pending.some((op) => op.kind === 'create' && op.incident.id === id) ||
    failed.some((f) => f.op.kind === 'create' && f.op.incident.id === id)
  )
}

/**
 * Send something that belongs to a search. Refused as from somebody who is
 * not on it, the crew is put on it once more (a team's own search needs no
 * approval) and it is sent again; then it says so in those words.
 */
export async function sendToSearch<A extends { error: unknown; status?: number }>(
  incidentId: string | null | undefined,
  send: () => PromiseLike<A>,
): Promise<A | { error: unknown; status?: number }> {
  const notOnIt = (a: { error: unknown }) => (a.error as { code?: unknown } | null)?.code === '42501'
  let answer = await send()
  if (!incidentId || !notOnIt(answer)) return answer
  if (await useIncidents.getState().ensureParticipant(incidentId)) answer = await send()
  return notOnIt(answer) ? { error: new Refused(NOT_ON_SEARCH), status: answer.status } : answer
}
const NOT_ON_SEARCH = 'You are not on this search. Join it again, then send this again.'

/**
 * The server answered, to this person, that there is no such incident:
 * command removed it, or took this crew off it. Nothing goes to it any more,
 * and the crew is told, because every screen still showed them on it.
 */
function tellGone(id: string, takenOff = false): void {
  const { cache, currentIncidentId, visible } = useIncidents.getState()
  const known = visible().find((i) => i.id === id)
  if (isUnsentIncident(id) || (!known && currentIncidentId !== id)) return
  useIncidents.setState({
    cache: cache.filter((i) => i.id !== id),
    currentIncidentId: currentIncidentId === id ? null : currentIncidentId,
  })
  const at = new Date().toISOString()
  useAlerts.getState().tell([
    {
      // They can join again and be taken off again: that is news too.
      id: takenOff ? `off:${id}:${at}` : `gone:${id}`,
      at,
      title: takenOff
        ? `You are no longer on ${known?.incident_number ?? 'your search'}`
        : `${known?.incident_number ?? 'Your search'} is no longer there`,
      body: takenOff
        ? 'Command took you off it. Your position no longer goes to it. If that is wrong, tell command by radio and join it again.'
        : 'Command removed it or took you off it. Open or join another search.',
      urgent: true,
      section: 'incident',
    },
  ])
}

/** This crew is on it through their own team. */
function isOwnTeams(incident: Incident): boolean {
  const { activeTeamId, teams } = useTeams.getState()
  return incident.team_id !== null && (activeTeamId === incident.team_id || teams.some((t) => t.id === incident.team_id))
}

/**
 * Command took this crew off a search they joined by hand. The incident itself
 * still answers, so it has to be asked. The team's own search and one this crew
 * opened are not: they are put on those again.
 */
async function isTakenOff(incident: Incident, uid: string): Promise<boolean> {
  if (incident.created_by === uid || isOwnTeams(incident)) return false
  const { data, error } = await supabase
    .from('incident_participants')
    .select('status')
    .eq('incident_id', incident.id)
    .eq('user_id', uid)
    .maybeSingle()
  return !error && (data as { status?: string } | null)?.status === 'removed'
}

const OPEN: IncidentStatus[] = ['active', 'suspended']

/**
 * With no team, only a search this crew opened in NavMate: a cache written
 * before the load was scoped can still hold other crews' private incidents
 * and command's, and adopting one would tag this crew's waypoints, tracks and
 * records to someone else's search.
 */
const inScope = (i: Incident, teamId: string | null, me: string | null) =>
  teamId ? i.team_id === teamId : i.team_id === null && i.created_by === me && isFieldCreated(i)
const isOpenFor = (i: Incident, teamId: string | null, me: string | null) => OPEN.includes(i.status) && inScope(i, teamId, me)
const openedBefore = (i: Incident, over: Incident) => Date.parse(i.created_at) <= Date.parse(over.ended_at ?? over.updated_at)

/** The search this crew was on, if it is over. */
function endedSearch(s: IncidentState, teamId: string | null): Incident | null {
  const last = s.visible().find((i) => i.id === (s.currentIncidentId ?? s.lastSearchId))
  if (!last || OPEN.includes(last.status)) return null
  return last.id === s.currentIncidentId || inScope(last, teamId, s.ownerId) ? last : null
}

export const useIncidents = create<IncidentState>()(
  persist(
    (set, get) => ({
      cache: [],
      pending: [],
      failed: [],
      loading: false,
      syncing: false,
      ownerId: null,
      currentIncidentId: null,
      lastSearchId: null,
      leaving: [],

      visible: () => (isAnothers(get().ownerId) ? NONE : merge(get().cache, get().failed, get().pending)),

      /*
       * The search being run right now.
       *
       * A joined incident wins over the team-scoped rule, because it is the
       * one the crew said out loud they are on — and it may carry another
       * team's id, or none at all when the command system opened it, so the
       * scope test would never find it.
       *
       * When their search ends, nothing is put in its place by itself: a crew
       * whose search command closed was moved to any other open one without a
       * word, and their clues and track were filed there. Until they choose
       * (`searchEnded`), what they record belongs to no search. One the team
       * opens after that is theirs again without asking.
       */
      activeIncident: (teamId) => {
        const { currentIncidentId, ownerId } = get()
        const all = get().visible()
        const joined = all.find((i) => i.id === currentIncidentId)
        if (joined && OPEN.includes(joined.status)) return joined
        const over = endedSearch(get(), teamId)
        return all.find((i) => isOpenFor(i, teamId, ownerId) && !(over && openedBefore(i, over))) ?? null
      },

      searchEnded: (teamId) => {
        const over = endedSearch(get(), teamId)
        if (!over || get().activeIncident(teamId)) return null
        return { over, others: get().visible().filter((i) => isOpenFor(i, teamId, get().ownerId)) }
      },

      goOnWith: (id) => {
        stayOn(id)
        set({ currentIncidentId: id, lastSearchId: id })
      },

      noteOn: (incident) => {
        const { lastSearchId, currentIncidentId, visible } = get()
        if (!incident || incident.id === lastSearchId) return
        const before = visible().find((i) => i.id === lastSearchId)
        set({ lastSearchId: incident.id })
        // Somebody on the team opened a newer one while theirs still runs.
        if (currentIncidentId === incident.id || !before || !OPEN.includes(before.status) || before.team_id !== incident.team_id) return
        useAlerts.getState().tell([
          {
            id: `moved:${before.id}:${incident.id}`,
            at: new Date().toISOString(),
            title: `You are now on ${incident.incident_number}`,
            body: `Your team opened it while ${before.incident_number} still runs. What you record goes to ${incident.incident_number}.`,
            urgent: true,
            section: 'incident',
          },
        ])
      },

      pendingCount: () => get().pending.length,

      load: async () => {
        const uid = await currentUserId()
        if (uid) {
          if (get().ownerId && get().ownerId !== uid) {
            // Another account: its unsent work is set aside under it, not lost.
            if (!setAsideFor('incidents', get().ownerId, { pending: get().pending, failed: get().failed })) return
            get().clearLocal()
          }
          if (uid) {
            const back = takeUnsent('incidents', uid)
            if (back) set({ ownerId: uid, pending: prependFrom(back, 'pending', get().pending), failed: prependFrom(back, 'failed', get().failed) })
          }
          set({ ownerId: uid })
        }

        if (!uid || !online() || get().loading) return
        set({ loading: true })
        try {
          await get().flush()
          if ((await signedInId()) !== uid) return
          /*
           * Whose incidents, said explicitly. RLS on this shared table lets
           * any signed-in user read every incident without an organisation,
           * so "everything readable with a client_id" was every crew's
           * private searches and, since the command wizard began setting
           * client_id too, every incident command opened — any of which the
           * no-team rule below could then take for this crew's own search.
           */
          const teams = await supabase
            .from('team_members')
            .select('team_id')
            .eq('user_id', uid)
          if (teams.error) throw teams.error
          const scope = incidentScopeFilter(
            uid,
            ((teams.data ?? []) as { team_id: string }[]).map((t) => t.team_id),
          )
          for (let attempt = 0; attempt < 2; attempt++) {
            const seqBefore = flushSeq
            const { data, error } = await supabase
              .from('incidents')
              .select(LISTED)
              .or(scope)
              .not('client_id', 'is', null)
              .order('created_at', { ascending: false })
            if (error) throw error
            // Legacy rows (`piw`, an outcome in `status`) read in the
            // contract's vocabulary, whatever wrote them. A command incident
            // this crew opened at a desk is not a field search: it reaches
            // the field app by being joined, like any other.
            let rows = ((data ?? []) as unknown as Record<string, unknown>[])
              .map((r) => normalizeIncident(withAround(r)))
              .filter(isFieldCreated)

            /*
             * A joined search is very often not one of those rows. The filter
             * above is what keeps command-created incidents out of a field
             * app that has no UI for them — but the moment a crew joins one,
             * it is the search they are on, so it is fetched by id and merged
             * in. One extra round trip, only while joined.
             */
            const current = get().currentIncidentId
            if (current && !rows.some((r) => r.id === current)) {
              const joined = await supabase
                .from('incidents')
                .select(LISTED)
                .eq('id', current)
                .maybeSingle()
              if (joined.data) {
                rows = [normalizeIncident(withAround(joined.data as unknown as Record<string, unknown>)), ...rows]
              } else if (!joined.error) {
                tellGone(current)
              } else {
                // No answer is not "gone": they are still on it.
                rows = [...get().cache.filter((i) => i.id === current), ...rows]
              }
            }
            // The list does not carry the answers: those read before stay.
            const before = new Map(get().cache.map((r) => [r.id, r]))
            set({
              cache: rows.map((r) => {
                const { more, more_at } = before.get(r.id) ?? {}
                return r.more || !more ? r : { ...r, more, more_at }
              }),
            })
            if (flushSeq === seqBefore) break
          }
        } catch (e) {
          console.warn('incidents load failed', errorMessage(e))
        } finally {
          set({ loading: false })
        }
      },

      flush: async () => {
        const sentNow: string[] = []
        const progressed = await drain<PendingOp>({
          name: 'incidents',
          get,
          set,
          signedInId,
          row: rowOf,
          send,
          landed: (op) => {
            set({ cache: applyOps(get().cache, [op]) })
            if (op.kind === 'create') sentNow.push(op.incident.id)
          },
        })
        if (progressed) flushSeq++
        // The save may have been a repeat of one whose answer was lost, and
        // command has worked on the incident since: show it as it is there.
        // What this phone still has to send stays on top (`visible`).
        for (const id of sentNow) void readBack(id)
      },

      openIncident: async (input) => {
        const uid = await currentUserId()
        if (!uid) return null

        const id = input.id ?? newId()
        const now = new Date().toISOString()
        // A wizard row (lib/wizard/rows.ts) carries the command system's
        // answers; its own columns fill the ones this app keeps too.
        const w = input.wizard_row ?? null
        const str = (k: string) => (typeof w?.[k] === 'string' ? (w[k] as string) : null)
        const num = (k: string) => (typeof w?.[k] === 'number' && Number.isFinite(w[k]) ? (w[k] as number) : null)
        const incident: Incident = {
          id,
          client_id: id,
          team_id: input.team_id ?? null,
          incident_number: input.incident_number ?? newIncidentNumber(new Date(), id),
          incident_type: input.incident_type,
          incident_name: input.incident_name.trim(),
          // Null: nobody said, and it is sent, because the column starts at 'medium'.
          urgency_level: str('urgency_level') as Incident['urgency_level'],
          status: 'active',
          lkp_lat: num('lkp_lat'),
          lkp_lng: num('lkp_lng'),
          lkp_time: str('lkp_time'),
          lkp_source: str('lkp_source'),
          incident_time: str('incident_time'),
          time_last_alive: str('time_last_alive'),
          summary: '',
          wizard_row: w,
          outcome: null,
          outcome_time: null,
          ended_at: null,
          created_by: uid,
          created_at: now,
          updated_at: now,
        }

        set({
          ownerId: uid,
          // Opening a search is saying you are on it, which matters when the
          // last thing this crew did was join someone else's.
          currentIncidentId: id,
          pending: [...get().pending, { kind: 'create', incident }],
        })
        if (input.wait === false) void get().flush()
        else await briefly(get().flush())
        return incident
      },

      updateIncident: async (id, patch) => {
        set({ pending: [...get().pending, { kind: 'update', id, patch }] })
        await briefly(get().flush())
      },

      closeIncident: async (id, choice) => {
        await get().updateIncident(id, closePatch(choice))
        if (get().currentIncidentId === id) set({ currentIncidentId: null })
      },

      listJoinable: async () => {
        if (!online()) return { rows: [], error: 'offline' }
        const { data, error } = await supabase.rpc('navmate_active_incidents')
        if (error) {
          console.warn('joinable incidents failed', errorMessage(error))
          return { rows: [], error: 'failed' }
        }
        return { rows: (data ?? []) as JoinableIncident[], error: null }
      },

      /*
       * Joining is online-only, and deliberately not queued.
       *
       * Everything else in this store is offline-first because capture must
       * always succeed — but a join is a question asked of a search that is
       * running somewhere else, and its answer (right password, wrong
       * password, the IC will decide) cannot be guessed on the device. A
       * queued join would tell a crew they were on a search they might not
       * be, which is worse than telling them to wait for signal.
       */
      joinIncident: async (id, password) => {
        if (!online()) return 'offline'
        await telling
        const { data, error } = await supabase.rpc('navmate_join_incident', {
          p_incident_id: id,
          p_password: password ?? null,
        })
        if (error) {
          console.warn('join failed', errorMessage(error))
          return 'error'
        }
        const result = (data ?? 'error') as JoinResult
        if (result === 'joined') {
          stayOn(id)
          set({ currentIncidentId: id })
          await get().load()
        }
        return result
      },

      leaveIncident: async (id) => {
        if (get().currentIncidentId === id) set({ currentIncidentId: null })
        const userId = await currentUserId()
        if (!userId) return false
        stayOn(id)
        const left: Leaving = { id, userId, waited: 0 }
        set({ leaving: [...get().leaving, left] })
        if (online()) await tellLeft(left)
        return !get().leaving.includes(left)
      },

      sendLeaving: async (workWaits) => {
        const me = await signedInId()
        if (!me || !online()) return
        const { leaving } = get()
        if (workWaits) {
          const next = leaving.map((l) => (l.userId === me && l.waited < LET_WORK_GO_FIRST ? { ...l, waited: l.waited + 1 } : l))
          if (next.some((l, i) => l !== leaving[i])) set({ leaving: next })
        }
        for (const l of get().leaving) {
          if (l.userId === me && (!workWaits || l.waited >= LET_WORK_GO_FIRST)) await tellLeft(l)
        }
      },

      roster: async (id) => {
        if (!online()) return []
        const { data, error } = await supabase.rpc('navmate_incident_roster', {
          p_incident_id: id,
        })
        if (error) {
          console.warn('roster failed', errorMessage(error))
          return []
        }
        return (data ?? []) as IncidentMember[]
      },

      setIncidentPassword: async (id, password) => {
        if (!online()) return 'offline'
        const { data, error } = await supabase.rpc('navmate_set_incident_password', {
          p_incident_id: id,
          p_password: password,
        })
        if (error) {
          console.warn('set password failed', errorMessage(error))
          return 'error'
        }
        return (data ?? 'error') as string
      },

      /*
       * A team's search is the whole team's — that has been the model since
       * incidents existed — but the command system decides who sees what it
       * sends by *participation*: assignments, messages, search areas, the
       * other units, a unit of one's own, a hazard report. Its trigger makes
       * only the incident's creator a participant, so every teammate working
       * the same search was invisible to command and command to them. The
       * join is idempotent and, for a member of the incident's team, needs
       * no password and no approval (migration 20261002000000).
       */
      ensureParticipant: async (id) => {
        const uid = await signedInId()
        if (!uid) return false
        const incident = get().visible().find((i) => i.id === id)
        // Not a team search, or this crew opened it: the creator is put on it
        // by the command system's own trigger, and any other search was
        // joined explicitly.
        if (!incident || !incident.team_id || incident.created_by === uid) return true
        // Only this crew's own team's search. Another team's search they
        // joined by hand is not re-asked for: if its IC has removed them,
        // asking again would file a join request they never made.
        if (!isOwnTeams(incident)) return true
        if (!online()) return false
        const key = `${uid}:${id}`
        const known = onSearch.get(key)
        if (known) return known
        const ask = (async () => {
          const { data, error } = await supabase.rpc('navmate_join_incident', {
            p_incident_id: id,
            p_password: null,
          })
          if (error) {
            console.warn('joining the team search failed', errorMessage(error))
            return false
          }
          // 'not_found' is an incident still in this phone's queue; anything
          // but 'joined' is asked again next time.
          return data === 'joined'
        })()
        onSearch.set(key, ask)
        const ok = await ask
        if (!ok) onSearch.delete(key)
        return ok
      },

      refresh: async (id) => {
        // As nobody, every incident looks removed.
        const uid = online() ? await signedInId() : null
        if (!uid) return
        const { data, error } = await supabase
          .from('incidents')
          .select(ONE_INCIDENT)
          .eq('id', id)
          .maybeSingle()
        if (error) return
        if (!data) {
          tellGone(id)
          return
        }
        const row = normalizeIncident(withMore(data as unknown as Record<string, unknown>))
        // A search that is over says so itself.
        if (get().currentIncidentId === id && OPEN.includes(row.status) && (await isTakenOff(row, uid))) {
          if (get().currentIncidentId === id) tellGone(id, true)
          return
        }
        const cache = get().cache
        const i = cache.findIndex((r) => r.id === id)
        if (i < 0) {
          // Only a search this crew is on comes into the list this way.
          if (get().currentIncidentId !== id) return
          set({ cache: [row, ...cache] })
          return
        }
        const prev = cache[i]
        if (
          prev.more &&
          // Read from this row: the list may have brought the new time with the old answers.
          prev.more_at === row.updated_at &&
          prev.updated_at === row.updated_at &&
          prev.status === row.status &&
          prev.current_ic_id === row.current_ic_id
        ) {
          return
        }
        const next = [...cache]
        next[i] = row
        set({ cache: next })
      },

      /*
       * Command can close, suspend or cancel a search, move its LKP or take
       * over as IC, and until this the field app found out only when it next
       * reloaded the whole list — so a crew kept publishing their track to,
       * and tagging waypoints with, a search command had closed. The change
       * itself is not read from the payload: a Realtime row carries every
       * column, the password hash among them, and this cache is persisted.
       * The row is re-read with the named columns instead.
       */
      subscribeIncident: (id) => {
        const channel = supabase
          .channel(`navmate-incident-${id}`)
          .on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'incidents', filter: `id=eq.${id}` },
            () => void get().refresh(id),
          )
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') void get().refresh(id)
          })
        return () => void supabase.removeChannel(channel)
      },

      retryFailed: async (which) => {
        const next = putBack<PendingOp>(get(), which)
        if (!next) return
        set(next)
        await get().flush()
      },

      discardFailed: () => set(thrownAway<PendingOp>(get(), rowOf)),

      clearLocal: () =>
        set({
          cache: [],
          pending: [],
          failed: [],
          ownerId: null,
          currentIncidentId: null,
          lastSearchId: null,
        }),
    }),
    {
      name: 'navmate.incidents.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        cache: s.cache,
        pending: s.pending,
        failed: s.failed,
        ownerId: s.ownerId,
        currentIncidentId: s.currentIncidentId,
        lastSearchId: s.lastSearchId,
        leaving: s.leaving,
      }),
    },
  ),
)
