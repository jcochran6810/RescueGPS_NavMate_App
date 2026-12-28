import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FieldAssignment, SearchArea } from '@/lib/command'
import type { Fix } from '@/lib/types'

/**
 * "Searched, nothing found" and "Found": kept on the phone, sent once, in the
 * right order, and honest about whether command has them.
 */

const calls: { table: string; op: string; row: Record<string, unknown>; opts?: unknown }[] = []
/** Answers by table and operation; the default is "accepted". */
let answerStatus: number | undefined
let answer: (table: string, op: string, row: Record<string, unknown>) => unknown = () => null

vi.mock('@/lib/supabase', () => ({
  errorMessage: (e: unknown) => String((e as { message?: string })?.message ?? e),
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: uid } } } }) },
    from: (table: string) => ({
      upsert: (rows: unknown, opts: unknown) => {
        const list = [rows].flat() as Record<string, unknown>[]
        const error = answer(table, 'upsert', list[0])
        for (const row of list) calls.push({ table, op: 'upsert', row, opts })
        return Promise.resolve({ error, status: error ? answerStatus : 201 })
      },
      update: (patch: Record<string, unknown>) => ({
        eq: () => {
          const error = answer(table, 'update', patch)
          calls.push({ table, op: 'update', row: patch })
          return Promise.resolve({ error })
        },
      }),
    }),
  },
}))
let uid = 'u1'

import { useSearchReports, isWaiting } from './useSearchReports'
import { useAssignments } from './useAssignments'
import { useSearchAreas } from './useSearchAreas'
import { useIncidents } from './useIncidents'
import { useIncidentShare, searchingNow } from './useIncidentShare'
import { stableId, taskPattern, readableInstructions } from '@/lib/searchReport'

const POLY = { type: 'Polygon', coordinates: [[[-94.8, 29.3], [-94.7, 29.3], [-94.7, 29.4], [-94.8, 29.3]]] }
const task = (over: Partial<FieldAssignment> = {}): FieldAssignment => ({
  id: '11111111-1111-4111-8111-111111111111', incident_id: 'inc', asset_id: 'unit-1', assigned_user_id: null, created_by: 'ic',
  title: 'A-1', instructions: null, segment_geom: POLY, pattern_type: null, track_spacing_m: null, target_speed_kts: null,
  priority: 'normal', status: 'assigned', created_at: '2026-09-24T10:00:00Z', updated_at: '2026-09-24T10:00:00Z', ...over,
})
const segment = (over: Partial<SearchArea> = {}): SearchArea => ({
  id: 'seg-1', incident_id: 'inc', name: 'R2', area_type: null, polygon: POLY, coordinates: null, status: 'pending', priority: null,
  segment_number: 2, along_start_m: 800, along_end_m: 1600, source: 'narrow_water', ...over,
})
const input = (over: object = {}) => ({
  incidentId: 'inc', unitId: 'unit-1', unitName: 'Boat 3', task: task() as FieldAssignment | null, segment: null as SearchArea | null,
  result: 'negative' as 'negative' | 'positive', percentCompleted: 75, crewTired: true, note: ' low light ', position: null, ...over,
})
const sent = (table: string) => calls.filter((c) => c.table === table)
const phone = (on: boolean) => vi.stubGlobal('navigator', { onLine: on })

beforeEach(() => {
  calls.length = 0
  answer = () => null
  answerStatus = undefined
  uid = 'u1'
  useIncidents.setState({ ensureParticipant: async () => true })
  vi.useRealTimers()
  phone(true)
  useSearchReports.setState({ reports: [], ownerId: null, syncing: false })
  useAssignments.setState({ byIncident: { inc: [task()] }, pending: [], failed: [], syncing: false, ownerId: 'u1', startedAt: {} })
  useSearchAreas.setState({ byIncident: { inc: [segment()] }, pendingMarks: [], startedAt: {}, ownerId: 'u1' })
  useIncidentShare.setState({ queue: [], unitIds: { inc: 'unit-1' }, unitOwner: 'u1', sending: false, lastPublishedAt: 0 })
})

describe('the id both systems work out', () => {
  it('is the one the command system makes for the same parts', () => {
    // From the command repository: stableId('river', 'seg-1', 1790330400000) and stableId('crew', 'a', null).
    expect(stableId('river', 'seg-1', 1790330400000)).toBe('river:1ras7a4orsa')
    expect(stableId('crew', 'a', null)).toBe('crew:olet6qpz8u')
  })
})

describe('searched, nothing found, on an assignment', () => {
  it('sends the search, the entry for command and the result on the task', async () => {
    await useAssignments.getState().setStatus(task(), 'searching')
    const started = useAssignments.getState().startedAt[task().id]
    const r = await useSearchReports.getState().report(input())
    const [effort] = sent('search_efforts')
    expect(effort.opts).toEqual({ onConflict: 'incident_id,client_id', ignoreDuplicates: true })
    expect(effort.row).toMatchObject({
      incident_id: 'inc', kind: 'area', status: 'counted', source: 'navmate', result: 'negative', recorded_by: 'u1',
      resource_id: 'unit-1', assignment_id: task().id, start_time: started, percent_completed: 75, result_notes: 'low light',
      details: { crew_very_tired: true, recorded_from: 'crew_report', label: 'A-1' },
    })
    expect((effort.row.geometry as { coordinates: number[][][] }).coordinates[0]).toHaveLength(4)
    // The chance of detection is not the crew's to give.
    expect(effort.row).not.toHaveProperty('pod')
    expect(effort.row).not.toHaveProperty('sweep_width_nm')
    const [event] = sent('field_events')
    expect(event.opts).toEqual({ onConflict: 'client_id', ignoreDuplicates: true })
    expect(event.row).toMatchObject({ event_type: 'assignment_complete', severity: 'info', description: 'Searched, nothing found · A-1 · 75 % searched · crew very tired · low light' })
    expect((event.row.extras as { search_report: { client_id: string } }).search_report.client_id).toBe(effort.row.client_id)
    expect(sent('field_assignments').at(-1)!.row).toMatchObject({ status: 'negative', percent_completed: 75, crew_tired: true, result_note: 'low light' })
    expect(r?.receivedAt).toBeTruthy()
    expect(useAssignments.getState().startedAt).toEqual({})
  })

  it('uses the track command drew when there is one, and leaves the place open when there is nothing', async () => {
    const line = '@track:{"type":"LineString","coordinates":[[-94.8,29.3],[-94.7,29.3]]}'
    expect(taskPattern(line)).toEqual([{ lat: 29.3, lon: -94.8 }, { lat: 29.3, lon: -94.7 }])
    expect(readableInstructions(`Start at the jetty\n${line}`)).toBe('Start at the jetty')
    await useSearchReports.getState().report(input({ task: task({ instructions: line, track_spacing_m: 926, target_speed_kts: 8 }) }))
    expect(sent('search_efforts')[0].row).toMatchObject({ kind: 'planned_pattern', track_spacing_nm: 0.5, search_speed_knots: 8, status: 'counted' })
    await useSearchReports.getState().report(input({ task: task({ id: 'b', segment_geom: null }) }))
    expect(sent('search_efforts')[1].row).toMatchObject({ kind: null, geometry: null, status: 'draft' })
  })

  it('waits out of signal, then goes once', async () => {
    phone(false)
    const r = await useSearchReports.getState().report(input())
    expect(calls).toHaveLength(0)
    expect(isWaiting(r!)).toBe(true)
    expect(r?.receivedAt).toBeNull()
    phone(true)
    // The first answer is lost on the way back: sent again, same ids.
    let lost = true
    answer = (t) => (t === 'search_efforts' && lost ? ((lost = false), { message: 'TypeError: Failed to fetch' }) : null)
    await useSearchReports.getState().flush()
    expect(isWaiting(useSearchReports.getState().reports[0])).toBe(true)
    await useSearchReports.getState().flush()
    await useSearchReports.getState().flush()
    expect(new Set(sent('search_efforts').map((c) => c.row.client_id)).size).toBe(1)
    expect(sent('search_efforts')).toHaveLength(2)
    expect(sent('field_events')).toHaveLength(1)
    expect(useSearchReports.getState().reports[0].receivedAt).toBeTruthy()
  })

  it('before the database update: the entry carries the whole report and the task reads complete', async () => {
    answer = (t, op, row) =>
      t === 'search_efforts' ? { code: 'PGRST205', message: "Could not find the table 'public.search_efforts' in the schema cache" }
        : op === 'update' && row.status === 'negative' ? { code: '23514', message: 'violates check constraint' } : null
    const r = await useSearchReports.getState().report(input())
    expect(r?.receivedAt).toBeTruthy()
    expect(sent('field_events')).toHaveLength(1)
    expect((sent('field_events')[0].row.extras as { search_report: object }).search_report).toMatchObject({ kind: 'area', percent_completed: 75 })
    expect(sent('field_assignments').at(-1)!.row).toEqual({ status: 'complete' })
    expect(useAssignments.getState().byIncident.inc[0].status).toBe('complete')
  })

  it('says so when the server refuses it, and stops trying', async () => {
    answer = (t) => (t === 'field_events' || t === 'search_efforts' ? { code: '23514', message: 'violates check constraint' } : null)
    await useSearchReports.getState().report(input())
    await useSearchReports.getState().flush()
    await useSearchReports.getState().flush()
    const [r] = useSearchReports.getState().reports
    expect(r.problem).toBeTruthy()
    expect(r.receivedAt).toBeNull()
    const n = calls.length
    await useSearchReports.getState().flush()
    expect(calls).toHaveLength(n)
  })

  it('a crew that is not on the incident yet: kept and said, never "received", and sent once it is', async () => {
    const asked: string[] = []
    let on = false
    useIncidents.setState({ ensureParticipant: async (id: string) => { asked.push(id); return on } })
    // The entry is taken from any account, and marked by the database as from outside.
    answer = (t) => (t === 'search_efforts' && !on ? { code: '42501', message: 'new row violates row-level security policy' } : null)
    await useSearchReports.getState().report(input())
    for (let i = 0; i < 6; i += 1) await useSearchReports.getState().flush()
    let [r] = useSearchReports.getState().reports
    expect(asked).toContain('inc')
    expect(isWaiting(r)).toBe(true)
    expect(r.receivedAt).toBeNull()
    expect(r.problem).toBeNull()
    expect(r.held).toMatch(/not on this incident/)
    on = true
    await useSearchReports.getState().flush()
    ;[r] = useSearchReports.getState().reports
    expect(isWaiting(r)).toBe(false)
    expect(r.receivedAt).toBeTruthy()
    expect(r.held).toBeNull()
  })

  it('one that is held can be put away by the crew; one on its way cannot', async () => {
    useIncidents.setState({ ensureParticipant: async () => false })
    phone(false)
    const r = await useSearchReports.getState().report(input())
    useSearchReports.getState().dismiss(r!.id)
    expect(useSearchReports.getState().reports).toHaveLength(1)
    phone(true)
    answer = (t) => (t === 'search_efforts' ? { code: '42501', message: 'an observer reads searches and does not add them' } : null)
    await useSearchReports.getState().flush()
    expect(useSearchReports.getState().reports[0].held).toBe('an observer reads searches and does not add them')
    useSearchReports.getState().dismiss(r!.id)
    expect(useSearchReports.getState().reports).toHaveLength(0)
  })

  it.each([
    ['the phone shows signal and nothing gets through', { message: 'TypeError: Failed to fetch', code: '' }, 0],
    ['the server is down', { message: '<html>502 Bad Gateway</html>' }, 502],
    ['too many requests', { message: 'Too many requests' }, 429],
    ['the sign-in has run out', { code: 'PGRST303', message: 'JWT expired' }, 401],
    ['the database is busy', { code: '57014', message: 'canceling statement due to statement timeout' }, 500],
  ])('%s: the report waits, however often it is tried', async (_, error, status) => {
    answer = () => error
    answerStatus = status
    await useSearchReports.getState().report(input())
    for (let i = 0; i < 6; i += 1) await useSearchReports.getState().flush()
    expect(useSearchReports.getState().reports[0].problem).toBeNull()
    expect(isWaiting(useSearchReports.getState().reports[0])).toBe(true)
    answer = () => null
    await useSearchReports.getState().flush()
    expect(useSearchReports.getState().reports[0].receivedAt).toBeTruthy()
    expect(sent('field_events').filter((c) => c.row.client_id)).not.toHaveLength(0)
  })

  it('is never sent under another sign-in, and comes back with its own', async () => {
    phone(false)
    await useSearchReports.getState().report(input())
    uid = 'u2'
    phone(true)
    await useSearchReports.getState().flush()
    expect(sent('search_efforts')).toHaveLength(0)
  })
})

describe('found', () => {
  it('goes as critical, with where the crew was', async () => {
    const at = '2026-09-24T12:00:00.000Z'
    await useSearchReports.getState().report(input({ result: 'positive', percentCompleted: null, crewTired: false, note: '', position: { lat: 29.35, lon: -94.75, at, accuracyM: 6 } }))
    expect(sent('field_events')[0].row).toMatchObject({ event_type: 'subject_found', severity: 'critical', lat: 29.35, lng: -94.75, description: 'Found · A-1' })
    expect((sent('search_efforts')[0].row.details as { found: object }).found).toEqual({ lat: 29.35, lng: -94.75, at, accuracy_m: 6 })
    expect(sent('field_assignments').at(-1)!.row.status).toBe('found')
  })

  it('without a position none is made up', async () => {
    await useSearchReports.getState().report(input({ result: 'positive', percentCompleted: null, crewTired: false, note: '' }))
    expect(sent('field_events')[0].row).toMatchObject({ lat: null, lng: null })
    expect(sent('search_efforts')[0].row.details).not.toHaveProperty('found')
  })
})

describe('a river segment', () => {
  it('files the search before the mark, under the id command works out from the mark', async () => {
    const r = await useSearchReports.getState().report(input({ task: null, segment: segment() }))
    const order = calls.map((c) => c.table)
    expect(order.indexOf('search_efforts')).toBeLessThan(order.indexOf('search_areas'))
    const mark = sent('search_areas')[0].row
    expect(mark).toMatchObject({ status: 'negative', searched_by: 'u1' })
    expect(sent('search_efforts')[0].row).toMatchObject({
      kind: 'river_segment', client_id: stableId('river', 'seg-1', Date.parse(mark.searched_at as string)), search_area_id: 'seg-1',
      details: { along_start_m: 800, along_end_m: 1600 },
    })
    expect(r?.receivedAt).toBeTruthy()
    expect(useSearchAreas.getState().pendingMarks).toHaveLength(0)
  })

  it('a mark waits for its report, whoever else syncs', async () => {
    phone(false)
    await useSearchReports.getState().report(input({ task: null, segment: segment() }))
    phone(true)
    await useSearchAreas.getState().flushMarks()
    expect(sent('search_areas')).toHaveLength(0)
    await useSearchReports.getState().flush()
    expect(calls.map((c) => c.table)).toEqual(['search_efforts', 'field_events', 'search_areas'])
  })
})

describe('the shared track says when the crew is searching', () => {
  const fix = (t: number) => ({ lat: 29.3, lon: -94.8, speed: 3, heading: 0, accuracy: 5, altitude: null, timestamp: t }) as Fix
  it('a crew that has said nothing is not reported as "not searching": command may have set it by radio', async () => {
    expect(searchingNow('inc', 'u1', 'unit-1')).toEqual({ searching: null, assignmentId: null })
    await useIncidentShare.getState().publish(fix(Date.now()), 'inc')
    expect(sent('asset_tracks')[0].row).not.toHaveProperty('extras')
    // Under way is something the crew said.
    await useAssignments.getState().setStatus(task(), 'en_route')
    expect(searchingNow('inc', 'u1', 'unit-1').searching).toBe(false)
  })

  it('from the task, only while it is being searched', async () => {
    const t = Date.now()
    await useIncidentShare.getState().publish(fix(t), 'inc')
    await useAssignments.getState().setStatus(task(), 'searching')
    useIncidentShare.setState({ lastPublishedAt: 0 })
    await useIncidentShare.getState().publish(fix(t + 15000), 'inc')
    await useSearchReports.getState().report(input())
    useIncidentShare.setState({ lastPublishedAt: 0 })
    await useIncidentShare.getState().publish(fix(t + 30000), 'inc')
    expect(sent('asset_tracks').map((c) => [(c.row.extras as { searching: boolean } | undefined)?.searching, c.row.assignment_id])).toEqual([
      [undefined, null], [true, task().id], [false, null],
    ])
  })

  it('and from a river segment this crew started, out of signal too', async () => {
    phone(false)
    await useSearchAreas.getState().markSegment(segment(), 'in_progress')
    expect(searchingNow('inc', 'u1', 'unit-1')).toEqual({ searching: true, assignmentId: null })
    await useSearchReports.getState().report(input({ task: null, segment: segment() }))
    expect(searchingNow('inc', 'u1', 'unit-1').searching).toBe(false)
    // Another crew's segment is not this crew's search.
    useSearchAreas.setState({ byIncident: { inc: [segment({ status: 'in_progress' })] }, startedAt: {} })
    expect(searchingNow('inc', 'u1', 'unit-1').searching).toBeNull()
  })
})
