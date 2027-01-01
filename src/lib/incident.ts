/**
 * Incident identity and the command handoff — the seam between NavMate (the
 * unit in the field) and RescueGPS (the incident command system).
 *
 * A unit on scene opens the incident; everything the team collects hangs off
 * it; and when an incident commander stands up RescueGPS, the handoff report
 * carries the whole picture across in that system's own table shapes and
 * field names, ready to be inserted rather than translated.
 */

import { currentMarkers, markerDrift } from '@/lib/markers'
import type { Incident, IncidentOutcome, SarRecord, CluePayload, DriftMarkerPayload, LkpPayload } from './types'
import { driftStartsAt, notRecorded } from './sar'
import { enteredAtMs, latestConditions, searchLkp, type SearchLkp } from './searchDatum'
import { NM_TO_KM } from './geo'
import type { Entry } from './wizard/answerStates.js'
import { wordsForPlace } from './wizard/answers'
import { forgetPlace, moreOf, withPatch } from './wizard/incidentRow'

/**
 * The incident types a field unit picks between — RescueGPS's own field
 * shortcut list (its field-activation screen), all valid against its
 * incidents CHECK constraint.
 */
export const INCIDENT_TYPES: { value: string; label: string }[] = [
  // The canonical PIW code (integration contract C1). NavMate wrote `piw`
  // until September 2026; it is still read as a synonym, never written.
  { value: 'missing_person_piw', label: 'Person in water' },
  { value: 'swimmer', label: 'Swimmer in trouble' },
  { value: 'kayak', label: 'Kayaker missing / overdue' },
  { value: 'jumper', label: 'Jumper / long fall' },
  { value: 'missing_vessel', label: 'Boat missing or overdue' },
  { value: 'capsized_vessel', label: 'Capsized vessel' },
  { value: 'vessel_in_distress', label: 'Vessel in distress' },
  { value: 'missing_person', label: 'Missing person' },
  { value: 'diver', label: 'Diver missing / overdue' },
  { value: 'life_raft', label: 'Life raft sighted' },
  { value: 'debris_field', label: 'Debris field found' },
  { value: 'found_watercraft', label: 'Empty boat found' },
  { value: 'debris_found', label: 'Debris or gear found' },
  { value: 'medical', label: 'Medical emergency' },
  { value: 'other', label: 'Something else' },
]

/**
 * Codes no longer offered, but still readable.
 *
 * A type is removed from the picker, never from this map. The code lives on in
 * every incident already opened with it — in this database and in the command
 * system's — and dropping the label would turn a closed search's type into the
 * raw string `jetski` on screen. Retiring a choice is a decision about what to
 * offer next time, not about what happened last time.
 */
const RETIRED_TYPE_LABELS: Record<string, string> = {
  jetski: 'Jet ski missing / overdue',
}

/**
 * Codes that mean the same thing as a canonical one. The server rewrites
 * `piw` on the way in (RescueGPS trigger `integ_normalize_incident`), but a
 * row cached on a phone before that, or a queued create from an old build,
 * can still carry it — so every read goes through here.
 */
const TYPE_ALIASES: Record<string, string> = {
  piw: 'missing_person_piw',
}

export function canonicalIncidentType(value: string): string {
  return TYPE_ALIASES[value] ?? value
}

export function incidentTypeLabel(value: string): string {
  const v = canonicalIncidentType(value)
  return (
    INCIDENT_TYPES.find((t) => t.value === v)?.label ??
    RETIRED_TYPE_LABELS[v] ??
    v
  )
}

/**
 * Kinds of search that are about something else, or about somebody on land,
 * until somebody says there may be a person in the water. The same as at
 * command. A kayaker or somebody who jumped is a person.
 */
const NOT_SOMEBODY_IN_THE_WATER = [
  'missing_vessel', 'vessel_in_distress', 'found_watercraft', 'life_raft', 'debris_found', 'debris_field',
  'missing_person', 'missing_person_land', 'medical', 'medical_emergency', 'other',
]
export function maySomebodyBeInTheWater(i: Incident): boolean {
  const said = (moreOf(i)?.details as Record<string, unknown> | undefined)?.piwPossibility
  return said === true || !NOT_SOMEBODY_IN_THE_WATER.includes(canonicalIncidentType(i.incident_type))
}

const FOUND_THINGS = ['found_watercraft', 'debris_found', 'debris_field', 'life_raft']
/** The search began with something found floating. When it was found is not when somebody went in: that was before. */
export const isFoundThing = (i: Pick<Incident, 'incident_type'>): boolean => FOUND_THINGS.includes(canonicalIncidentType(i.incident_type))

/** People who were reported ("How many people") and are not on the list: nobody knows anything about them. */
export function peopleNotListed(i: Incident | null, listed: number): number {
  const reported = Math.floor(Number((i && (moreOf(i)?.details as Record<string, unknown> | undefined)?.peopleCount) ?? 0))
  return reported > listed ? reported - listed : 0
}

/**
 * What the time on the card counts from. Never "running": a search opened an
 * hour after somebody was last seen has not been going since then, and one
 * nobody gave a time for counts only from when it was opened.
 */
export function countsFrom(i: Pick<Incident, 'incident_type' | 'incident_time' | 'lkp_time' | 'created_at'>): { atMs: number; since: string } {
  const type = canonicalIncidentType(i.incident_type)
  const ms = (iso: string | null) => (iso ? Date.parse(iso) : NaN)
  const [there, happened] = [ms(i.lkp_time), ms(i.incident_time)]
  if (Number.isFinite(there) && !(happened < there - 60_000)) {
    return { atMs: there, since: isFoundThing(i) ? 'since found' : type === 'missing_vessel' ? 'since last contact' : type === 'other' ? 'since then' : 'since last seen' }
  }
  if (Number.isFinite(happened)) return { atMs: happened, since: type === 'missing_person_piw' ? 'since they went in' : 'since it happened' }
  return { atMs: Date.parse(i.created_at), since: 'since it was opened' }
}

/* -------------------------------------------------------------------------
 * Status vs outcome (integration contract C2)
 *
 * `status` is lifecycle only — active, suspended, closed, cancelled. How a
 * search ended is `outcome`. NavMate used to write the outcome into `status`
 * (`found_alive` and friends); those rows are still readable here and are
 * normalised on the server for anything still queued on an old phone.
 * ---------------------------------------------------------------------- */

export const OUTCOME_LABEL: Record<IncidentOutcome, string> = {
  found_alive: 'Found alive',
  found_deceased: 'Found deceased',
  not_found: 'Not found, search ended',
  false_alarm: 'False alarm',
}

/** How a crew can close an incident: an outcome, or cancelled. */
export type CloseChoice = IncidentOutcome | 'cancelled'

export const CLOSE_OPTIONS: { value: CloseChoice; label: string }[] = [
  { value: 'found_alive', label: OUTCOME_LABEL.found_alive },
  { value: 'found_deceased', label: OUTCOME_LABEL.found_deceased },
  { value: 'not_found', label: OUTCOME_LABEL.not_found },
  { value: 'false_alarm', label: OUTCOME_LABEL.false_alarm },
  { value: 'cancelled', label: 'Cancelled' },
]

/** Asked before the search is closed: the result goes to command and stops everybody. */
export function closeQuestion(number: string, choice: CloseChoice): string {
  const label = CLOSE_OPTIONS.find((o) => o.value === choice)!.label
  return `Close ${number} as "${label}"? Command and every crew on it see this, and the search stops for all of them. Only command can open it again.`
}

/** Asked before a crew leaves a search. `unsent`: what is still on this phone, in words. */
export function leaveQuestion(number: string, unsent: string | null): string {
  return [
    `Leave ${number}? Command no longer sees where you are, and its tasks and messages no longer reach this phone.`,
    ...(unsent ? [`Not sent yet: ${unsent}. Once you leave, command may refuse what has not been sent.`] : []),
  ].join(' ')
}

/** Said while a search is suspended. It is not over: the crew stays on it. */
export const SUSPENDED_NOTICE = {
  title: 'This search is suspended',
  body: 'Command has stopped it for now. Ask command by radio what to do next. You stay on it: what you record still goes to it, and this notice goes when the search starts again.',
}

/**
 * Asked before the team at the top is changed while a search is on, or null
 * when the search does not notice. The team decides which search a teammate's
 * phone is on, and under which team everything is saved.
 */
export function teamChangeQuestion(c: {
  /** The search now, and after the change. */
  from: Pick<Incident, 'id' | 'incident_number'> | null
  to: Pick<Incident, 'id' | 'incident_number'> | null
  fromTeam: string
  toTeam: string
}): string | null {
  if (!c.from) return null
  const number = c.from.incident_number
  if (c.to?.id === c.from.id) {
    return `You are on ${number}. You stay on it, but this phone no longer works with what ${c.fromTeam} recorded there, and what you record next is saved under ${c.toTeam}. Change anyway?`
  }
  const lost = `This takes you off ${number}: command no longer sees where you are, its tasks, messages and survival clock go from this phone`
  return c.to
    ? `${lost}, and you go to ${c.to.incident_number} instead. Change anyway?`
    : `${lost}, and what you record next goes to no search. Change anyway?`
}

const LEGACY_OUTCOMES: IncidentOutcome[] = [
  'found_alive',
  'found_deceased',
  'not_found',
  'false_alarm',
]

/**
 * The write that closes an incident. An outcome closes it with the result and
 * the time; cancelling is a lifecycle state of its own and carries no outcome.
 */
export function closePatch(
  choice: CloseChoice,
  now: Date = new Date(),
): Partial<Incident> {
  if (choice === 'cancelled') return { status: 'cancelled' }
  const at = now.toISOString()
  return { status: 'closed', outcome: choice, outcome_time: at, ended_at: at }
}

/**
 * A row in the vocabulary of the contract, whatever it was written in:
 * `piw` becomes `missing_person_piw`, an outcome in `status` moves to
 * `outcome` with `status = closed`, and `completed` becomes `closed`.
 */
export function normalizeIncident<T extends Incident>(i: T): T {
  let next = i
  const type = canonicalIncidentType(i.incident_type)
  if (type !== i.incident_type) next = { ...next, incident_type: type }
  const legacy = LEGACY_OUTCOMES.find((o) => o === i.status)
  if (legacy) {
    next = { ...next, status: 'closed', outcome: i.outcome ?? legacy }
  } else if (i.status === 'completed') {
    next = { ...next, status: 'closed' }
  }
  return next
}

/* -------------------------------------------------------------------------
 * Whose incident is it
 *
 * `incidents` is the command system's table, shared, and its transitional
 * read policy lets every signed-in user read every incident that has no
 * organisation — which is every incident on this database. So "what RLS lets
 * me read" is not "my incidents", and NavMate must say which ones it means.
 * ---------------------------------------------------------------------- */

/**
 * Opened in NavMate rather than in the command system.
 *
 * NavMate sets `client_id` to the incident's own id, and a team incident
 * carries `team_id`, which only NavMate writes. "client_id is not null" used
 * to be enough, until the command wizard started using `client_id` as its own
 * retry-safe save key (a random UUID, never equal to the id) on 2026-09-30 —
 * after which every command incident looked field-created.
 */
export function isFieldCreated(i: {
  id: string
  client_id: string | null
  team_id: string | null
}): boolean {
  return i.team_id != null || (i.client_id != null && i.client_id === i.id)
}

/**
 * The PostgREST filter for the incidents this crew works: the ones they
 * opened themselves, and their teams'. A command incident they have joined is
 * fetched separately by id. Ids only ever come from the session and the
 * crew's own team rows, but anything that is not a UUID is dropped anyway —
 * this string is spliced into a query.
 */
export function incidentScopeFilter(uid: string, teamIds: readonly string[]): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const teams = teamIds.filter((t) => uuid.test(t))
  if (!uuid.test(uid)) throw new Error('incidentScopeFilter: not a user id')
  return teams.length > 0
    ? `created_by.eq.${uid},team_id.in.(${teams.join(',')})`
    : `created_by.eq.${uid}`
}

/**
 * Whether this crew's write to the incident row would land.
 *
 * The incident is the command system's row: its creator, its current IC and
 * (for a NavMate team's search) the team can change it. Anyone else — a crew
 * on a search they joined — is refused by RLS, and PostgREST reports a
 * refused UPDATE as success with no rows, so the change would show on the
 * phone and never reach command. What such a crew records goes in their own
 * `sar_records`, which command reads and the fan-out carries into its tables.
 */
export function canUpdateIncident(
  i: Pick<Incident, 'created_by' | 'team_id' | 'current_ic_id'>,
  uid: string | null,
  activeTeamId: string | null,
): boolean {
  if (!uid) return false
  if (i.created_by === uid || i.current_ic_id === uid) return true
  return i.team_id != null && i.team_id === activeTeamId
}

/** "Active", "Suspended", "Cancelled", or "Closed · Found alive". */
export function incidentStatusLabel(i: Pick<Incident, 'status' | 'outcome'>): string {
  const n = normalizeIncident({ incident_type: '', ...i } as Incident)
  switch (n.status) {
    case 'active':
      return 'Active'
    case 'suspended':
      return 'Suspended'
    case 'cancelled':
      return 'Cancelled'
    default:
      return n.outcome && OUTCOME_LABEL[n.outcome] ? `Closed · ${OUTCOME_LABEL[n.outcome]}` : 'Closed'
  }
}

/**
 * INC-YYMMDD-XXXXX — RescueGPS's field-activation format, with the random
 * tail widened from four digits to five base-32 characters because their
 * four digits can collide and the column upstream is UNIQUE. Two units
 * opening incidents offline cannot check uniqueness, so the number has to
 * carry it.
 */
export function newIncidentNumber(now = new Date(), seed?: string): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${String(now.getFullYear()).slice(2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ' // no 0/O/1/I/L
  let tail = ''
  if (seed) {
    // Deterministic from the incident's uuid, so retries agree.
    const hex = seed.replace(/[^0-9a-f]/gi, '')
    for (let i = 0; i < 5; i++) {
      const n = parseInt(hex.slice(i * 6, i * 6 + 6) || '0', 16)
      tail += alphabet[n % alphabet.length]
    }
  } else {
    for (let i = 0; i < 5; i++) {
      tail += alphabet[Math.floor(Math.random() * alphabet.length)]
    }
  }
  return `INC-${date}-${tail}`
}

/* -------------------------------------------------------------------------
 * The handoff report
 * ---------------------------------------------------------------------- */

/**
 * The note of an LKP on a search command runs. This crew may not write the
 * incident's own times, and command's screens show a field LKP's position,
 * source and note only, so when the person went in and was last seen alive
 * go in the note. In UTC: command may be in another time zone.
 */
export function lkpNoteForCommand(note: string, payload: LkpPayload): string {
  const utc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`
  return [
    payload.time_in_water ? `In the water since ${utc(payload.time_in_water)}` : '',
    payload.last_seen_alive ? `Last seen alive ${utc(payload.last_seen_alive)}` : '',
    note,
  ]
    .filter(Boolean)
    .join('. ')
}

export interface HandoffInput {
  incident: Incident
  /** Who answered what about the search, and when (store/useAnswers). */
  entries?: { event_type: string; description: string; details: unknown; created_at: string }[]
  records: SarRecord[]
  /**
   * Who is being looked for, already in `victims` column names. Optional
   * because the handoff has always worked without it and an export that
   * refuses to run for a missing description is worse than one that says
   * nothing about it.
   */
  victims?: Record<string, unknown>[]
  /** The LKP on the screens (`searchLkp`). Worked out here when not given. */
  lkp?: SearchLkp | null
}

/** The other answers. What was said about a place goes along only with that place. */
function answersFor(incident: Incident, lkp: { lat: number; lon: number } | null, entries: NonNullable<HandoffInput['entries']>): Record<string, unknown> {
  const more = moreOf(incident)
  if (!more) return {}
  const row = { lat: incident.lkp_lat, lng: incident.lkp_lng }
  const details = (more.details ?? {}) as Record<string, unknown>
  const words = wordsForPlace(String(details.areaDescription ?? ''), row, entries as Entry[])
  const here = withPatch({ ...incident, more }, { ...(lkp ? forgetPlace(incident, { lat: lkp.lat, lng: lkp.lon }) : {}), ...(words ? {} : { 'details.areaDescription': null }) })
  return here.more ?? {}
}

/**
 * Everything RescueGPS needs to adopt this search, keyed by its own tables:
 * the `incidents` insert payload (the exact shape its field-activation
 * screen sends, `lkp_source: 'field_gps'` included), `lkp_history` rows,
 * `field_drift_data` rows (its cleanest drift-seeding channel — a measured
 * drift card beats every forecast), clues as `field_events`, conditions in
 * its API naming, and `simulate_drift_params` for its drift engine with a
 * canonical leeway_type.
 */
export function incidentHandoff(input: HandoffInput): string {
  const { incident, records } = input
  const inIncident = records.filter((r) => r.incident_id === incident.id)

  const lkps = inIncident.filter((r) => r.kind === 'lkp')
  const lkp = input.lkp !== undefined ? input.lkp : searchLkp({ records: inIncident, incident }).lkp
  const answers = answersFor(incident, lkp, input.entries ?? [])
  const conditions = latestConditions(inIncident)
  const { current } = conditions
  // Left out while the current in use already has it in (see EnvironmentPayload).
  const wind = current?.includesWind ? null : conditions.wind
  const markers = currentMarkers(inIncident.filter((r) => r.kind === 'drift_marker'))
  const clues = inIncident.filter((r) => r.kind === 'clue')

  const iso = (atMs: number | null | undefined) => (atMs == null ? null : new Date(atMs).toISOString())
  // The same rule the worksheet uses: drift runs from whichever is LATER, the
  // LKP or the time in the water. Taking the entry time whenever it existed
  // double-counts the drift an LKP taken later already contains.
  const startMs = lkp && lkp.timeMs !== null ? driftStartsAt(lkp.timeMs, lkp.timeInWaterMs) : null
  const hoursAdrift =
    startMs != null ? Math.max(0, (Date.now() - startMs) / 3_600_000) : null

  return JSON.stringify(
    {
      format: 'rescuegps-navmate/incident-handoff',
      version: 1,
      generated_at: new Date().toISOString(),
      incident: {
        client_id: incident.client_id,
        incident_number: incident.incident_number,
        incident_type: canonicalIncidentType(incident.incident_type),
        incident_name: incident.incident_name,
        urgency_level: incident.urgency_level,
        status: normalizeIncident(incident).status,
        outcome: normalizeIncident(incident).outcome ?? null,
        // The position the crew is searching from, whether it was typed in the
        // wizard, set by command or recorded here.
        lkp_lat: lkp?.lat ?? null,
        lkp_lng: lkp?.lon ?? null,
        lkp_time: iso(lkp?.timeMs),
        lkp_source: lkp ? (lkp.owner === 'crew' ? (lkp.source === 'gps' ? 'field_gps' : lkp.source) : incident.lkp_source) : null,
        incident_time: incident.incident_time,
        time_last_alive: incident.time_last_alive,
        summary: incident.summary,
        // The other answers: the boat, the trip, who told us.
        ...answers,
      },
      timeline_events: (input.entries ?? []).map(({ event_type, description, details, created_at }) => ({ event_type, description, details, created_at })),
      // Their table name, their column names — an insert, not a translation.
      victims: input.victims ?? [],
      lkp_history: lkps.map((r) => ({
        lat: r.lat,
        lng: r.lon,
        time: r.recorded_at,
        source: (r.payload as LkpPayload).source,
        entered_at: iso(enteredAtMs(r)),
        notes: r.note,
      })),
      field_drift_data: markers
        .map((m) => m.payload as DriftMarkerPayload)
        .filter((p) => p.retrieve != null)
        // A pick-up nobody can read a drift from keeps its two positions, and
        // its drift stays empty rather than looking measured.
        .map((p) => (markerDrift(p).why === null ? p : { ...p, set_deg: undefined, drift_kts: undefined, distance_nm: undefined }))
        .map((p) => ({
          marker_type: p.marker_type,
          deploy_lat: p.deploy.lat,
          deploy_lng: p.deploy.lon,
          deploy_time: p.deploy.time,
          retrieve_lat: p.retrieve!.lat,
          retrieve_lng: p.retrieve!.lon,
          retrieve_time: p.retrieve!.time,
          distance_km:
            p.distance_nm != null
              ? Math.round(p.distance_nm * NM_TO_KM * 1000) / 1000
              : null,
          bearing: p.set_deg != null ? Math.round(p.set_deg) : null,
          speed_knots:
            p.drift_kts != null ? Math.round(p.drift_kts * 100) / 100 : null,
        })),
      field_events: clues.map((c) => ({
        event_type: 'clue_found',
        severity: 'info',
        description:
          `${(c.payload as CluePayload).clue_type}${c.note ? `: ${c.note}` : ''}`,
        lat: c.lat,
        lng: c.lon,
        recorded_at: c.recorded_at,
      })),
      // Each from the newest record that holds it, with the time it was read.
      environmental: {
        wind_speed_kts: conditions.wind?.kts ?? null,
        wind_direction_deg: conditions.wind?.fromDeg ?? null,
        wind_read_at: iso(conditions.wind?.atMs),
        current_speed_kts: current?.kts ?? null,
        current_direction_deg: current?.towardDeg ?? null,
        current_read_at: iso(current?.atMs),
        current_includes_wind: current?.includesWind ?? false,
        water_temp_c: conditions.waterTemp?.c ?? null,
        water_temp_read_at: iso(conditions.waterTemp?.atMs),
      },
      simulate_drift_params: lkp
        ? {
            lat: lkp.lat,
            lng: lkp.lon,
            // Null is "not recorded". 0 would be a flat calm nobody saw.
            wind_speed_kts: wind?.kts ?? null,
            wind_direction_deg: wind?.fromDeg ?? null,
            current_speed_kts: current?.kts ?? null,
            current_direction_deg: current?.towardDeg ?? null,
            leeway_type: lkp.objectKey,
            leeway_type_assumed: lkp.objectAssumed,
            duration_hrs:
              hoursAdrift != null
                ? Math.max(1, Math.ceil(hoursAdrift) + 6)
                : 24,
            ...notRecorded(wind?.kts ?? null, current?.kts ?? null, current?.includesWind),
          }
        : null,
    },
    null,
    2,
  )
}

/**
 * The records that belong to the search being run right now.
 *
 * Team scope alone is not enough, and the gap was a real one: the datum
 * worksheet filtered by team and nothing else, so the LKP, the conditions, the
 * drift markers and their countdowns from the *previous* search kept feeding
 * it after a new incident was opened. A crew would open a fresh incident and
 * find a datum already computed, running off a set of numbers from a search
 * that had finished.
 *
 * With an incident open, the answer is that incident's records. Untagged ones
 * are included only while there is **no** incident — that is the LKP-first
 * case this app is built around, where the position is stamped before anyone
 * has opened anything, and `IncidentCard` adopts those records the moment one
 * is opened. Once an incident exists, an untagged record is by definition from
 * before it and has already had its chance to be adopted.
 *
 * Closing an incident therefore clears the worksheet, which is the intent: the
 * search is over, and the next one starts from nothing.
 */
export function recordsForSearch<
  T extends { team_id: string | null; incident_id: string | null },
>(records: T[], teamId: string | null, incidentId: string | null): T[] {
  return records.filter((r) => {
    const inScope = teamId ? r.team_id === teamId : r.team_id === null
    if (!inScope) return false
    return incidentId ? r.incident_id === incidentId : r.incident_id === null
  })
}
