/**
 * What a crew says about its own search: "searched, nothing found" or
 * "found", how much of it was done, whether the crew was very tired, and a
 * note. Pure: the queue is `store/useSearchReports.ts`.
 *
 * One report becomes one row of the command system's `search_efforts` table.
 * Command lowers the chance of the searched water from it, so the row says
 * where and when the search was, never how good it was: the sweep width and
 * the chance of detection are command's. The same report also goes as a
 * `field_events` row, which is what command reads on a database that does not
 * have the search table yet.
 *
 * The id is worked out from the task and the time, so pressing Send twice, or
 * a retry whose first answer was lost, files one search. The rule is the same
 * as the command system's (`stableId`, frontend/api-lib/searchEffort.js, and
 * `segmentSearchId`, frontend/src/store/riverSegmentStore.js there): change
 * one and the other must change with it.
 */
import { parsePolygon, searchAreaRing, type FieldAssignment, type LatLon, type SearchArea } from '@/lib/command'

export type SearchResult = 'negative' | 'positive'

/** Metres in a nautical mile. */
const NM_M = 1852
export const NOTE_MAX = 1000

/** One id for the same parts every time, on every device (cyrb53). */
export function stableId(prefix: string, ...parts: unknown[]): string {
  const text = parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('|')
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${prefix}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`
}

/** The track command drew for a task (an `@track:` line in its instructions), or null. */
export function taskPattern(instructions: string | null | undefined): LatLon[] | null {
  const line = (instructions ?? '').split('\n').find((l) => l.startsWith('@track:'))
  if (!line) return null
  try {
    const g = JSON.parse(line.slice('@track:'.length)) as { type?: string; coordinates?: unknown }
    if (g?.type !== 'LineString' || !Array.isArray(g.coordinates) || g.coordinates.length < 2) return null
    const pts = g.coordinates.map((c) => (Array.isArray(c) ? { lat: Number(c[1]), lon: Number(c[0]) } : { lat: NaN, lon: NaN }))
    return pts.every((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180) ? pts : null
  } catch {
    return null
  }
}

/** Instructions a person reads: without command's machine-readable lines. */
export function readableInstructions(text: string | null | undefined): string {
  return (text ?? '')
    .split('\n')
    .filter((l) => !/^@\w+:/.test(l))
    .join('\n')
    .trim()
}

const ringGeometry = (ring: LatLon[]) => {
  const coords = ring.map((p) => [p.lon, p.lat])
  const [a, b] = [coords[0], coords[coords.length - 1]]
  if (a[0] !== b[0] || a[1] !== b[1]) coords.push([...a])
  return { type: 'Polygon', coordinates: [coords] }
}

export interface ReportInput {
  incidentId: string
  userId: string
  unitId: string | null
  unitName: string | null
  /** What was searched: a task from command, or one of its river segments. */
  task?: FieldAssignment | null
  segment?: SearchArea | null
  result: SearchResult
  percentCompleted: number | null
  crewTired: boolean
  note: string
  /** When the crew said it was searching. Null when it never did. */
  startedAt: string | null
  endedAt: string
  /** Where the crew was when it found them. Null: no position. */
  position: { lat: number; lon: number; at: string; accuracyM: number | null } | null
}

export type Row = Record<string, unknown>

export interface BuiltReport {
  /** `search_efforts.client_id`. */
  id: string
  title: string
  effort: Row
  event: Row
}

export const RESULT_LABEL: Record<SearchResult, string> = {
  negative: 'Searched, nothing found',
  positive: 'Found',
}

/** The two rows one report is sent as. `eventId` is the event's own id. */
export function buildReport(r: ReportInput, eventId: string): BuiltReport {
  const { task = null, segment = null } = r
  const pattern = task ? taskPattern(task.instructions) : null
  const ring = segment ? searchAreaRing(segment) : task ? parsePolygon(task.segment_geom) : null
  const geometry = pattern
    ? { type: 'LineString', coordinates: pattern.map((p) => [p.lon, p.lat]) }
    : ring
      ? ringGeometry(ring)
      : null
  const kind = segment ? 'river_segment' : pattern ? 'planned_pattern' : ring ? 'area' : null
  const note = r.note.trim().slice(0, NOTE_MAX) || null
  const title = segment?.name || task?.title || (segment ? 'River segment' : 'Search assignment')
  const id = segment
    ? stableId('river', segment.id, Date.parse(r.endedAt))
    : stableId('crew', task?.id ?? r.unitId ?? r.unitName, r.startedAt ?? r.endedAt)
  const spacingNm = pattern && Number(task?.track_spacing_m) > 0 ? Number(task?.track_spacing_m) / NM_M : null
  const start = r.startedAt && r.startedAt <= r.endedAt ? r.startedAt : null

  const details: Row = {
    label: title,
    recorded_from: segment ? 'river_segment' : 'crew_report',
    ...(r.crewTired ? { crew_very_tired: true } : {}),
    ...(segment && Number.isFinite(segment.along_start_m as number) && Number.isFinite(segment.along_end_m as number)
      ? { along_start_m: segment.along_start_m, along_end_m: segment.along_end_m }
      : {}),
    ...(r.result === 'positive' && r.position
      ? { found: { lat: r.position.lat, lng: r.position.lon, at: r.position.at, accuracy_m: r.position.accuracyM } }
      : {}),
  }
  const effort: Row = {
    incident_id: r.incidentId,
    client_id: id,
    kind,
    // Without an outline or a track nothing can be worked out from it yet:
    // command fills the place in.
    status: geometry ? 'counted' : 'draft',
    source: 'navmate',
    recorded_by: r.userId,
    resource_id: task?.asset_id ?? r.unitId,
    asset_name: r.unitName,
    assignment_id: task?.id ?? null,
    search_area_id: segment?.id ?? null,
    start_time: start,
    end_time: r.endedAt,
    geometry,
    track_spacing_nm: spacingNm,
    search_speed_knots: pattern ? (task?.target_speed_kts ?? null) : null,
    percent_completed: r.percentCompleted,
    result: r.result,
    result_notes: note,
    details,
  }
  const said = [
    RESULT_LABEL[r.result],
    title,
    r.result === 'negative' && r.percentCompleted !== null ? `${r.percentCompleted} % searched` : null,
    r.crewTired ? 'crew very tired' : null,
    note,
  ].filter(Boolean).join(' · ')
  // The report as command reads it from the event: the same row, without what the event itself carries.
  const inside = Object.entries(effort).filter(
    ([k, v]) => !['incident_id', 'recorded_by'].includes(k) && v !== null && v !== undefined,
  )
  const event: Row = {
    client_id: eventId,
    user_id: r.userId,
    incident_id: r.incidentId,
    asset_id: r.unitId,
    event_type: r.result === 'positive' ? 'subject_found' : task ? 'assignment_complete' : 'status_update',
    severity: r.result === 'positive' ? 'critical' : 'info',
    description: said,
    lat: r.position?.lat ?? null,
    lng: r.position?.lon ?? null,
    recorded_at: r.endedAt,
    extras: { search_report: Object.fromEntries(inside) },
  }
  return { id, title, effort, event }
}

/**
 * The search table, or one of its columns, is not there yet: a database the
 * update has not been run on. Not a refusal, the event carries the report.
 */
export function isSearchTableMissing(error: unknown): boolean {
  const e = (error ?? {}) as { code?: string; message?: string }
  if (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(e.code ?? '')) return true
  return /search_efforts/.test(e.message ?? '') && /does not exist|schema cache|could not find/i.test(e.message ?? '')
}
