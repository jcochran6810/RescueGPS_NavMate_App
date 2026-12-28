/**
 * Incident identity and the command handoff — the seam between NavMate (the
 * unit in the field) and RescueGPS (the incident command system).
 *
 * A unit on scene opens the incident; everything the team collects hangs off
 * it; and when an incident commander stands up RescueGPS, the handoff report
 * carries the whole picture across in that system's own table shapes and
 * field names, ready to be inserted rather than translated.
 */

import { currentMarkers } from '@/lib/markers'
import type { Incident, IncidentOutcome, SarRecord, CluePayload, DriftMarkerPayload, EnvironmentPayload, LkpPayload } from './types'
import { canonicalObjectKey, driftStartsAt } from './sar'
import { NM_TO_KM } from './geo'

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
  { value: 'missing_vessel', label: 'Missing / overdue vessel' },
  { value: 'capsized_vessel', label: 'Capsized vessel' },
  { value: 'vessel_in_distress', label: 'Vessel in distress' },
  { value: 'missing_person', label: 'Missing person' },
  { value: 'diver', label: 'Diver missing / overdue' },
  { value: 'life_raft', label: 'Life raft sighted' },
  { value: 'debris_field', label: 'Debris field found' },
  { value: 'medical', label: 'Medical emergency' },
  { value: 'other', label: 'Other' },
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
  not_found: 'Search ended — not found',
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
      return n.outcome ? `Closed · ${OUTCOME_LABEL[n.outcome]}` : 'Closed'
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
  records: SarRecord[]
  /**
   * Who is being looked for, already in `victims` column names. Optional
   * because the handoff has always worked without it and an export that
   * refuses to run for a missing description is worse than one that says
   * nothing about it.
   */
  victims?: Record<string, unknown>[]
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
  const latestLkp = lkps[0] ?? null
  const lkpPayload = latestLkp?.payload as LkpPayload | undefined
  const environment = inIncident.find((r) => r.kind === 'environment')
  const env = environment?.payload as EnvironmentPayload | undefined
  const markers = currentMarkers(inIncident.filter((r) => r.kind === 'drift_marker'))
  const clues = inIncident.filter((r) => r.kind === 'clue')

  const lkpTime = incident.lkp_time ?? latestLkp?.recorded_at ?? null
  // The same rule the worksheet uses: drift runs from whichever is LATER, the
  // LKP or the time in the water. `incident_time ?? lkpTime` took the entry
  // time whenever it existed, which double-counts the drift an LKP taken
  // later already contains — inflating the hours handed to command.
  const startMs = lkpTime
    ? driftStartsAt(
        new Date(lkpTime).getTime(),
        incident.incident_time ? new Date(incident.incident_time).getTime() : null,
      )
    : incident.incident_time
      ? new Date(incident.incident_time).getTime()
      : null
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
        lkp_lat: incident.lkp_lat,
        lkp_lng: incident.lkp_lng,
        lkp_time: lkpTime,
        lkp_source: incident.lkp_source ?? 'field_gps',
        incident_time: incident.incident_time,
        time_last_alive: incident.time_last_alive,
        summary: incident.summary,
      },
      // Their table name, their column names — an insert, not a translation.
      victims: input.victims ?? [],
      lkp_history: lkps.map((r) => ({
        lat: r.lat,
        lng: r.lon,
        time: r.recorded_at,
        source: (r.payload as LkpPayload).source,
        notes: r.note,
      })),
      field_drift_data: markers
        .map((m) => m.payload as DriftMarkerPayload)
        .filter((p) => p.retrieve != null)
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
      environmental: {
        wind_speed_kts: env?.wind_kts ?? null,
        wind_direction_deg: env?.wind_from_deg ?? null,
        current_speed_kts: env?.current_kts ?? null,
        current_direction_deg: env?.current_toward_deg ?? null,
        water_temp_c: env?.water_temp_c ?? null,
      },
      simulate_drift_params:
        incident.lkp_lat != null && incident.lkp_lng != null
          ? {
              lat: incident.lkp_lat,
              lng: incident.lkp_lng,
              wind_speed_kts: env?.wind_kts ?? 0,
              wind_direction_deg: env?.wind_from_deg ?? 0,
              current_speed_kts: env?.current_kts ?? 0,
              current_direction_deg: env?.current_toward_deg ?? 0,
              leeway_type: canonicalObjectKey(
                lkpPayload?.object_type ?? 'person_in_water',
              ),
              duration_hrs:
                hoursAdrift != null
                  ? Math.max(1, Math.ceil(hoursAdrift) + 6)
                  : 24,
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
