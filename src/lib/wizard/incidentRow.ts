/**
 * The answers about a search that this app keeps beside the columns it has
 * always read: the wizard's own columns, and what is in incidents.details.
 *
 * On the phone they are in `incident.more`, and a change to them travels in
 * the same patch as any other change, a detail as `details.key`. Without
 * `more` this phone has never read them, which is not the same as "nobody
 * answered".
 *
 * Read by name, each of them. The phone numbers of whoever reported it and
 * the join password are not on the list: they stay at command.
 */
import { haversineNM } from '@/lib/geo'
import type { Incident } from '@/lib/types'
import { DETAIL, samePoint, type Patch } from './answers'
import { areaStillHolds, INCIDENT_DETAIL_KEYS, wholeBox } from './rows'

type Row = Record<string, unknown>

/** What of an incident says whether and what was answered. */
export type AnsweredFields = Partial<Pick<Incident, 'incident_type' | 'wizard_row' | 'more'>>

/** Answers this phone can send and never shows. */
export const KEPT_AT_COMMAND = ['reporterPhone', 'reporterContact', 'eyewitnessContact', 'medicalConditionCodes', 'medicalNotes', 'incidentPassword']

const COLUMNS = [
  'incident_sub_type', 'incident_time_estimated', 'time_last_alive_estimated', 'activity_at_incident', 'possibly_injured',
  'lkp_is_exact', 'lkp_confidence', 'witness_name', 'reporter_name', 'reporter_relation',
  'vessel_name', 'vessel_type', 'vessel_length', 'vessel_color', 'vessel_registration',
]
const DETAILS = INCIDENT_DETAIL_KEYS.filter((k) => !KEPT_AT_COMMAND.includes(k)) as string[]
/** Columns a crew may write and does not read back. */
const WRITE_ONLY = ['reporter_phone', 'witness_phone']

export const ANSWER_COLUMNS = [...COLUMNS, ...DETAILS.map((k) => `details->${k}`)].join(', ')

const pick = (row: Row, keys: string[]): Row =>
  Object.fromEntries(keys.filter((k) => row[k] !== undefined && row[k] !== null).map((k) => [k, row[k]]))

/** A row as the server answered `ANSWER_COLUMNS`, with the answers under `more`. */
export function withMore(row: Row): Incident {
  const own = Object.fromEntries(Object.entries(row).filter(([k]) => !COLUMNS.includes(k) && !DETAILS.includes(k)))
  return { ...own, more: { ...pick(row, COLUMNS), details: pick(row, DETAILS) }, more_at: row.updated_at } as unknown as Incident
}

/** The two answers the list of searches carries: how far from its position the thing can be. */
const AROUND = ['positionRadiusNm', 'areaBounds']
export const AROUND_COLUMNS = AROUND.map((k) => `details->${k}`).join(', ')

/** A row of the list, with those two under `around`. */
export function withAround(row: Row): Incident {
  const own = Object.fromEntries(Object.entries(row).filter(([k]) => !AROUND.includes(k)))
  return { ...own, around: pick(row, AROUND) } as unknown as Incident
}

/** `more` of a search started here, until it has been read back. */
export const moreOf = (i: AnsweredFields): Row | undefined => {
  const w = i.wizard_row
  return i.more ?? (w ? { ...pick(w, COLUMNS), details: pick((w.details ?? {}) as Row, DETAILS) } : undefined)
}

/** The database row as far as this phone knows it, for `incidentAnswers`. Null: the answers were never read. */
export function answerRow(i: Incident): Row | null {
  const more = moreOf(i)
  return more ? { ...i, ...more } : null
}

/** A change as columns, and as details to merge into what is there. */
export function splitPatch(patch: Patch): { columns: Row; details: Row | null } {
  const entries = Object.entries(patch)
  const details = entries.filter(([k]) => k.startsWith(DETAIL)).map(([k, v]) => [k.slice(DETAIL.length), v] as const)
  return {
    columns: Object.fromEntries(entries.filter(([k]) => !k.startsWith(DETAIL))),
    details: details.length > 0 ? Object.fromEntries(details) : null,
  }
}

/** Details with a change in them: null takes an answer out, everything else that is there stays. */
export function mergeDetails(now: Row, change: Row): Row {
  return Object.fromEntries(Object.entries({ ...now, ...change }).filter(([k, v]) => !(k in change) || (v !== null && v !== undefined)))
}

/** A search on this phone with a change in it. */
export function withPatch(i: Incident, patch: Patch): Incident {
  const { columns, details } = splitPatch(patch)
  const isAnswer = (k: string) => COLUMNS.includes(k)
  const own = Object.fromEntries(Object.entries(columns).filter(([k]) => !isAnswer(k) && !WRITE_ONLY.includes(k)))
  const more = moreOf(i)
  if (!more) return { ...i, ...own }
  return {
    ...i,
    ...own,
    more: {
      ...more,
      ...Object.fromEntries(Object.entries(columns).filter(([k]) => isAnswer(k))),
      details: pick(mergeDetails((more.details ?? {}) as Row, details ?? {}), DETAILS),
    },
  }
}

/** What is said about a position, and about no other. */
const ABOUT_THE_PLACE = { columns: ['lkp_is_exact', 'lkp_confidence'], details: ['positionKnown', 'positionRadiusNm', 'areaBounds', 'areaDescription', 'confidenceLevel', 'positionSource'] }

/**
 * What goes with a position that comes from somewhere else than an answer (the
 * LKP card, a position logged before the search): everything that was said
 * about the one before is taken out. It stays on the record. The same position
 * again: nothing.
 */
export function forgetPlace(i: Pick<Incident, 'lkp_lat' | 'lkp_lng'>, to: { lat: number | null; lng: number | null }): Patch {
  if (samePoint({ lat: i.lkp_lat, lng: i.lkp_lng }, to)) return {}
  return Object.fromEntries([...ABOUT_THE_PLACE.columns, ...ABOUT_THE_PLACE.details.map((k) => DETAIL + k)].map((k) => [k, null]))
}

/** Kinds this app has a row of its own for in its drift table (lib/sar). Anything else stays "assumed". */
const DRIFTS_AS: Record<string, string> = {
  kayak: 'kayak_sea', canoe: 'canoe', paddleboard: 'standup_paddleboard', sailboat: 'sailboat_monohull', life_raft: 'life_raft_deep', cooler: 'cooler_small',
}

/** From the middle of an area to its corner, in nm: how far off that position can be. Null: no area, or it is about another position. */
export function areaReachNm(a: Row): number | null {
  const box = wholeBox(a.areaBounds)
  if (!box || !areaStillHolds(a)) return null
  return Math.ceil(haversineNM(box.south, box.west, box.north, box.east) * 50) / 100 || null
}

/** What was answered about the place and the kind, for this phone's own datum. Left out: nobody said, or this app has no row for it. */
export function saidForDatum(i: (AnsweredFields & Pick<Incident, 'lkp_lat' | 'lkp_lng'>) | null): { errorNM?: number; objectKey?: string } {
  const row = i && moreOf(i)
  if (!row) return {}
  const d = (row.details ?? {}) as Row
  const place = { lkpLat: i.lkp_lat, lkpLng: i.lkp_lng, areaBounds: d.areaBounds }
  const radius = Number(d.positionRadiusNm) > 0 ? Number(d.positionRadiusNm) : null
  // An area without a circle (an older search, or a command that kept only the box): never as good as a GPS point.
  const errorNM = radius === null ? areaReachNm(place) : areaStillHolds({ ...place, positionRadiusNm: radius }) ? radius : null
  const kind = { missing_vessel: d.watercraftType ?? row.vessel_type, found_watercraft: d.foundVesselType, debris_found: d.debrisType }[i.incident_type as string]
  const objectKey = DRIFTS_AS[String(kind ?? '')]
  return { ...(errorNM ? { errorNM } : {}), ...(objectKey ? { objectKey } : {}) }
}
