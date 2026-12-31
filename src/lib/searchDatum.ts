/**
 * What a search works from: which last known position (LKP), which wind and
 * current, and the datum they give. The Datum screen, the Search pattern
 * screen, the survival strip, the four steps and the handoff to command all
 * read these functions, so they cannot show two different answers.
 */
import type { CommandLkp } from '@/store/useSearchAreas'
import type { EnvironmentPayload, Incident, LkpPayload, SarRecord } from './types'
import { haversineNM } from './geo'
import { readNumber } from './typedNumber'
import { saidForDatum, type AnsweredFields } from './wizard/incidentRow'
import {
  computeDatumFromHistory,
  LKP_ERROR_NM,
  searchObjectType,
  type CurrentReading,
  type DatumResult,
  type LkpSource,
  type WindReading,
} from './sar'

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t) ? t : null
}

/* -------------------------------------------------------------------------
 * The last known position
 * ---------------------------------------------------------------------- */

/**
 * When an LKP was typed in. The phone's own clock (`entered_at`), held to the
 * server's stamp so a phone running ahead cannot win for ever. A row from
 * before `entered_at` existed has only that stamp.
 */
export function enteredAtMs(r: SarRecord): number {
  const typed = ms((r.payload as LkpPayload | null)?.entered_at)
  const made = ms(r.created_at)
  if (typed === null) return made ?? 0
  return made === null ? typed : Math.min(typed, made)
}

/**
 * The crew's LKP in use: the one entered last, whatever time it says the
 * person was last seen. A crew that corrects a position types the same time
 * again, or an earlier one.
 */
export function currentLkp(records: SarRecord[]): SarRecord | null {
  let best: SarRecord | null = null
  for (const r of records) {
    if (r.kind !== 'lkp' || r.deleted_at || r.lat == null || r.lon == null) continue
    if (
      best === null ||
      enteredAtMs(r) > enteredAtMs(best) ||
      (enteredAtMs(r) === enteredAtMs(best) && r.recorded_at > best.recorded_at)
    ) {
      best = r
    }
  }
  return best
}

export type LkpOwner = 'crew' | 'incident' | 'command'

/** The LKP a search runs on, with where it came from. */
export interface SearchLkp {
  lat: number
  lon: number
  /** When the person was at this position. Null: nobody said. */
  timeMs: number | null
  owner: LkpOwner
  source: LkpSource
  objectKey: string
  errorNM: number
  /** Nobody gave these; the figure is this app's default and is said to be. */
  objectAssumed: boolean
  errorAssumed: boolean
  timeInWaterMs: number | null
  note: string
  /** Tells one LKP from the next: position and time. */
  key: string
}

/** What this crew decided about the LKP, kept on the phone (store/useSearchPlan). */
export interface LkpChoice {
  /** Stay on the crew's own LKP, or on the incident's, where the two differ. */
  use?: 'crew' | 'incident'
  /** What the incident's LKP was when that was decided. */
  incidentKey?: string | null
  /** Filled in by the crew for an LKP that came without them. */
  objectKey?: string
  errorNM?: number
}

/** Two positions this close are one position that went through a database column. */
const SAME_PLACE_NM = 0.02
const SAME_TIME_MS = 60_000

const lkpKey = (lat: number, lon: number, timeMs: number | null) =>
  `${lat.toFixed(5)},${lon.toFixed(5)},${timeMs === null ? '?' : Math.round(timeMs / SAME_TIME_MS)}`

/** The three sources this app has an error figure for. Anything else is an estimate. */
function sourceOf(raw: string | null | undefined): LkpSource {
  if (raw === 'gps' || raw === 'field_gps' || raw === 'gps_device') return 'gps'
  if (raw === 'witness' || raw === 'eyewitness') return 'witness'
  return 'estimated'
}

function fromRecord(r: SarRecord): SearchLkp {
  const p = r.payload as LkpPayload
  const source = sourceOf(p.source)
  const timeMs = ms(r.recorded_at)
  const known = Number.isFinite(p.position_error_nm) && p.position_error_nm >= 0
  return {
    lat: r.lat!,
    lon: r.lon!,
    timeMs,
    owner: 'crew',
    source,
    objectKey: searchObjectType(p.object_type).key,
    errorNM: known ? p.position_error_nm : LKP_ERROR_NM[source],
    objectAssumed: !p.object_type,
    errorAssumed: !known,
    timeInWaterMs: ms(p.time_in_water),
    note: r.note,
    key: lkpKey(r.lat!, r.lon!, timeMs),
  }
}

type IncidentLkpFields = Pick<Incident, 'lkp_lat' | 'lkp_lng' | 'lkp_time' | 'lkp_source' | 'incident_time'> & AnsweredFields

function fromIncident(
  incident: IncidentLkpFields | null,
  fallback: CommandLkp | null,
  joined: boolean,
  choice: LkpChoice | null,
  person: string | undefined,
): SearchLkp | null {
  const onRow = incident != null && incident.lkp_lat != null && incident.lkp_lng != null
  const at = onRow
    ? { lat: Number(incident.lkp_lat), lon: Number(incident.lkp_lng), time: incident.lkp_time, source: incident.lkp_source }
    : fallback
  if (!at || !Number.isFinite(at.lat) || !Number.isFinite(at.lon)) return null
  const timeMs = ms(at.time)
  const source = sourceOf(at.source)
  // What the crew chose here, else what was answered about the search.
  const said = saidForDatum(incident)
  const objectKey = choice?.objectKey ?? said.objectKey ?? (incident?.incident_type === 'missing_person_piw' ? person : undefined)
  const errorNM = choice?.errorNM ?? (onRow ? said.errorNM : undefined)
  return {
    lat: at.lat,
    lon: at.lon,
    timeMs,
    owner: joined ? 'command' : 'incident',
    source,
    // Nobody said what is being looked for, or how good the position is: the
    // defaults for its source are used, and shown as assumed.
    objectKey: searchObjectType(objectKey ?? 'person_in_water').key,
    errorNM: errorNM ?? LKP_ERROR_NM[source],
    objectAssumed: objectKey === undefined,
    errorAssumed: errorNM === undefined,
    timeInWaterMs: ms(incident?.incident_time),
    note: '',
    key: lkpKey(at.lat, at.lon, timeMs),
  }
}

export interface SearchLkpInput {
  /** This search's records (`recordsForSearch`). */
  records: SarRecord[]
  incident: IncidentLkpFields | null
  /** Command's LKP history, for an incident whose own row has none. */
  commandLkp?: CommandLkp | null
  /** Command runs this search and this crew joined it (`!canUpdateIncident`). */
  joined?: boolean
  choice?: LkpChoice | null
  /** What the life jacket answers say is drifting (lib/victim driftsAs). Left out: not known. */
  person?: string
}

export interface SearchLkpAnswer {
  lkp: SearchLkp | null
  /** The one that is not used, when the crew and the incident differ. */
  other: SearchLkp | null
  /** The crew keeps its own LKP, and the incident's has moved since. */
  incidentMoved: boolean
}

/**
 * The LKP to search from, out of the crew's own and the incident's.
 *
 * - One of them: that one.
 * - The same place and time: the crew's record, which also says what is being
 *   looked for and how good the position is.
 * - On a search command runs, command's, unless the crew saw the person
 *   later. On the crew's own search the incident's: recording an LKP writes
 *   it there, so where they differ somebody has moved it since.
 * - A crew that chose stays with its choice, and is told when the incident's
 *   moves again.
 */
export function searchLkp(input: SearchLkpInput): SearchLkpAnswer {
  const { records, joined = false, choice = null, person } = input
  const record = currentLkp(records)
  const crew = record ? fromRecord(record) : null
  // The time in the water the crew typed went on its own incident as well, so
  // where the two differ somebody has corrected it since. On a search command
  // runs it could not go there: the earlier of the two is used.
  const told = ms(input.incident?.incident_time)
  if (crew && crew.timeInWaterMs !== null && told !== null) {
    crew.timeInWaterMs = joined ? Math.min(crew.timeInWaterMs, told) : told
  }
  const theirs = fromIncident(input.incident, input.commandLkp ?? null, joined, choice, person)
  if (!crew || !theirs) return { lkp: crew ?? theirs, other: null, incidentMoved: false }

  const samePlace = haversineNM(crew.lat, crew.lon, theirs.lat, theirs.lon) <= SAME_PLACE_NM
  const sameTime =
    theirs.timeMs === null || crew.timeMs === null || Math.abs(theirs.timeMs - crew.timeMs) <= SAME_TIME_MS
  if (samePlace && sameTime) return { lkp: crew, other: null, incidentMoved: false }

  const seenLater = joined && crew.timeMs !== null && theirs.timeMs !== null && crew.timeMs > theirs.timeMs
  const use = choice?.use ?? (seenLater ? 'crew' : 'incident')
  // What the crew said they are looking for still holds at a moved position.
  const moved: SearchLkp = theirs.objectAssumed
    ? { ...theirs, objectKey: crew.objectKey, objectAssumed: crew.objectAssumed }
    : theirs
  return use === 'crew'
    ? { lkp: crew, other: moved, incidentMoved: choice?.use === 'crew' && choice.incidentKey !== theirs.key }
    : { lkp: moved, other: crew, incidentMoved: false }
}

/**
 * When the person went into the water, as far as anybody has said; null when
 * nobody has. A crew that leaves "Time in water" blank says it is the time of
 * its position. So once that position is corrected to an earlier time, the
 * incident's later one, which came from the first try, no longer holds.
 */
export function wentInMs(lkp: SearchLkp | null, incidentTime: string | null | undefined): number | null {
  if (lkp?.timeInWaterMs != null) return lkp.timeInWaterMs
  const told = ms(incidentTime)
  return told !== null && lkp?.owner === 'crew' && lkp.timeMs !== null ? Math.min(told, lkp.timeMs) : told
}

/**
 * The incident's time in the water after the crew records an LKP. The time
 * typed; else what the incident has, unless the person was already here
 * before that. A later position never moves it: they went in when they did.
 */
export function incidentTimeAfter(
  has: string | null | undefined,
  lkp: { recorded_at: string; time_in_water?: string | null },
): string {
  if (lkp.time_in_water) return lkp.time_in_water
  const told = ms(has)
  return told === null || Date.parse(lkp.recorded_at) < told ? lkp.recorded_at : has!
}

/** "Your LKP", "LKP on the incident", "Command LKP". */
export function lkpName(l: Pick<SearchLkp, 'owner'>): string {
  if (l.owner === 'crew') return 'Your LKP'
  return l.owner === 'command' ? 'Command LKP' : 'LKP on the incident'
}

/* -------------------------------------------------------------------------
 * Wind, current and water temperature
 * ---------------------------------------------------------------------- */

const environments = (records: SarRecord[]) =>
  records.filter((r) => r.kind === 'environment' && !r.deleted_at && ms(r.recorded_at) !== null)

const isNumber = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n)

/** The note "Use as current" puts on its record. Older records have only this to go by. */
export const MARKER_NOTE = 'From drift marker observation'

type Read<T> = T & { recordId: string; note: string }

/**
 * Every wind somebody read, oldest first. A speed and its direction are one
 * reading: a speed with no direction moves nothing anywhere, so it is not
 * one. No wind (0 kn) is known, and needs no direction.
 */
export function windReadings(records: SarRecord[]): Read<WindReading>[] {
  return environments(records)
    .flatMap((r) => {
      const p = r.payload as EnvironmentPayload
      if (!isNumber(p.wind_kts) || (p.wind_kts > 0 && !isNumber(p.wind_from_deg))) return []
      return [{ atMs: ms(r.recorded_at)!, kts: p.wind_kts, fromDeg: p.wind_from_deg ?? 0, recordId: r.id, note: r.note }]
    })
    .sort((a, b) => a.atMs - b.atMs)
}

/** Every current somebody read, oldest first; the same rule as `windReadings`. */
export function currentReadings(records: SarRecord[]): (Read<CurrentReading> & { fromMarker: boolean })[] {
  return environments(records)
    .flatMap((r) => {
      const p = r.payload as EnvironmentPayload
      if (!isNumber(p.current_kts) || (p.current_kts > 0 && !isNumber(p.current_toward_deg))) return []
      return [
        {
          atMs: ms(r.recorded_at)!,
          kts: p.current_kts,
          towardDeg: p.current_toward_deg ?? 0,
          ...(p.current_includes_wind ? { includesWind: true } : {}),
          fromMarker: p.current_from_marker === true || r.note === MARKER_NOTE,
          recordId: r.id,
          note: r.note,
        },
      ]
    })
    .sort((a, b) => a.atMs - b.atMs)
}

/** What is known now, each from the newest record that holds it, with its own time. */
export interface Conditions {
  wind: Read<WindReading> | null
  current: (Read<CurrentReading> & { fromMarker: boolean }) | null
  waterTemp: { atMs: number; c: number; recordId: string } | null
}

/**
 * The newest wind, current and water temperature, each on its own. A record
 * often holds only one of them (a current read off a drift marker), and must
 * not wipe out the others.
 */
export function latestConditions(records: SarRecord[]): Conditions {
  let waterTemp: Conditions['waterTemp'] = null
  for (const r of environments(records)) {
    const c = (r.payload as EnvironmentPayload).water_temp_c
    const atMs = ms(r.recorded_at)!
    if (isNumber(c) && (waterTemp === null || atMs > waterTemp.atMs)) waterTemp = { atMs, c, recordId: r.id }
  }
  return {
    wind: windReadings(records).at(-1) ?? null,
    current: currentReadings(records).at(-1) ?? null,
    waterTemp,
  }
}

/** Colder than any water, or hotter than any sea: the wrong unit, or a slip. */
export const notWater = (c: number): boolean => c < -2.5 || c > 45
export const NOT_WATER = 'That is not a water temperature. Check the number and the unit'

/** What the boxes of the conditions card hold, as typed. */
export interface TypedConditions {
  windFrom: string
  windKts: string
  currentToward: string
  currentKts: string
  waterTemp: string
}

/**
 * The typed conditions as a record, or what is wrong with them. Only what was
 * typed goes in: a reading copied from an earlier record would carry a new
 * time and pass for a fresh one. A speed needs its direction (nothing can be
 * drifted by "15 kn"); a direction may be kept on its own.
 */
export function readConditions(
  typed: TypedConditions,
  toCelsius: (t: number) => number,
): { payload: EnvironmentPayload } | { problem: string } {
  const [windFrom, windKts, toward, currentKts, temp] = [
    typed.windFrom, typed.windKts, typed.currentToward, typed.currentKts, typed.waterTemp,
  ].map(readNumber)
  const all = [windFrom, windKts, toward, currentKts, temp]
  if (all.some((n) => n !== null && !Number.isFinite(n))) return { problem: 'Use numbers only' }
  if (all.every((n) => n === null)) return { problem: 'Type what you read first' }
  if ((windKts ?? 0) < 0 || (currentKts ?? 0) < 0) return { problem: 'A speed cannot be below zero' }
  if ((windKts ?? 0) > 0 && windFrom === null) return { problem: 'Say where the wind blows from' }
  if ((currentKts ?? 0) > 0 && toward === null) return { problem: 'Say where the current flows to' }
  if (temp !== null && notWater(toCelsius(temp))) return { problem: NOT_WATER }
  const deg = (n: number | null) => (n === null ? null : ((n % 360) + 360) % 360)
  return {
    payload: {
      ...(windFrom !== null || windKts !== null ? { wind_from_deg: deg(windFrom), wind_kts: windKts } : {}),
      ...(toward !== null || currentKts !== null
        ? { current_toward_deg: deg(toward), current_kts: currentKts }
        : {}),
      ...(temp !== null ? { water_temp_c: toCelsius(temp) } : {}),
    },
  }
}

/** Faster than most water runs, or stronger than most wind blows. Real in a tidal cut or a hurricane, so asked, not refused. */
const ASK_CURRENT_KN = 4
const ASK_WIND_KN = 65

/** What to ask before these conditions are used, or null: "8.5" for "0.85" moves the search area by miles. */
export function askAboutConditions(p: EnvironmentPayload): string | null {
  const odd = [
    (p.current_kts ?? 0) > ASK_CURRENT_KN ? `a current of ${p.current_kts} kn` : '',
    (p.wind_kts ?? 0) > ASK_WIND_KN ? `a wind of ${p.wind_kts} kn` : '',
  ].filter(Boolean)
  return odd.length > 0 ? `You typed ${odd.join(' and ')}. That is very strong. Is it right?` : null
}

/* -------------------------------------------------------------------------
 * The datum
 * ---------------------------------------------------------------------- */

/**
 * The datum of a search at a moment, from the LKP in use and every reading.
 * An LKP with no time cannot be drifted: it is worked out as if it were now,
 * and `driftUnknown` says so.
 */
export function searchDatum(lkp: SearchLkp, records: SarRecord[], atMs: number): DatumResult {
  const startMs = lkp.timeMs ?? atMs
  const result = computeDatumFromHistory({
    lkp: { lat: lkp.lat, lon: lkp.lon, time: startMs },
    at: atMs,
    objectType: searchObjectType(lkp.objectKey),
    lkpErrorNM: lkp.errorNM,
    timeInWater: lkp.timeInWaterMs,
    wind: windReadings(records),
    current: currentReadings(records),
  })
  return lkp.timeMs === null ? { ...result, driftUnknown: true } : result
}
