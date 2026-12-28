import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import type { FieldAssignment, SearchArea } from '@/lib/command'
import type { Fix } from '@/lib/types'
import { stableId } from '@/lib/searchReport'
import { flushAll } from '@/lib/syncAll'
import { unsent } from '@/lib/unsent'
import { supabase } from '@/lib/supabase'
import { useAuth } from './useAuth'
import { useSearchReports, type NewReport } from './useSearchReports'
import { useAssignments } from './useAssignments'
import { useSearchAreas } from './useSearchAreas'
import { useIncidents } from './useIncidents'
import { useIncidentShare, searchingNow } from './useIncidentShare'

/**
 * "Searched, nothing found" and "Found": kept on the phone, sent once, in the
 * right order, and honest about whether command has them.
 */

const OTHER = '22222222-2222-4222-8222-222222222222'
const POLY = { type: 'Polygon', coordinates: [[[-94.8, 29.3], [-94.7, 29.3], [-94.7, 29.4], [-94.8, 29.3]]] }
const task = (over: Partial<FieldAssignment> = {}): FieldAssignment => ({
  id: 'task-1', incident_id: 'inc', asset_id: 'unit-1', assigned_user_id: null, created_by: 'ic',
  title: 'A-1', instructions: null, segment_geom: POLY, pattern_type: null, track_spacing_m: null, target_speed_kts: null,
  priority: 'normal', status: 'assigned', created_at: '2026-09-24T10:00:00Z', updated_at: '2026-09-24T10:00:00Z', ...over,
})
const segment = (over: Partial<SearchArea> = {}): SearchArea => ({
  id: 'seg-1', incident_id: 'inc', name: 'R2', area_type: null, polygon: POLY, coordinates: null, status: 'pending', priority: null,
  segment_number: 2, along_start_m: 800, along_end_m: 1600, source: 'narrow_water', ...over,
})
const input = (over: Partial<NewReport> = {}): NewReport => ({
  incidentId: 'inc', unitId: 'unit-1', unitName: 'Boat 3', task: task(), segment: null,
  result: 'negative', percentCompleted: 75, crewTired: true, note: ' low light ', position: null, ...over,
})
const onSegment = (over: Partial<NewReport> = {}) => input({ task: null, segment: segment(), ...over })

type Body = Record<string, unknown>
const reports = () => useSearchReports.getState()
const sent = (table: string) => server.sent(table) as Body[]
const changes = (table: string) => server.sent(table, 'PATCH') as Body[]
const writes = () => server.asked.filter((a) => a.method !== 'GET' && !a.table.startsWith('rpc/')).map((a) => a.table)
const phone = (on: boolean) => vi.stubGlobal('navigator', { onLine: on })
const no = (code: string, message: string, status = 400): Reply => ({ status, body: { code, message, details: null, hint: null } })
const outside = no('42501', 'new row violates row-level security policy for table "search_efforts"', 403)

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  localStorage.clear()
  server.reset()
  phone(true)
  useAuth.setState({ user: null })
  useIncidents.setState({ cache: [], pending: [], failed: [], syncing: false, ownerId: ME, currentIncidentId: null, ensureParticipant: async () => true })
  reports().clearLocal()
  useSearchReports.setState({ syncing: false })
  useAssignments.setState({ byIncident: { inc: [task()] }, pending: [], failed: [], syncing: false, ownerId: ME, startedAt: {} })
  useSearchAreas.setState({ byIncident: { inc: [segment()] }, pendingMarks: [], failedMarks: [], startedAt: {}, ownerId: ME })
  useIncidentShare.setState({ queue: [], refused: {}, sentUpTo: {}, unitIds: { inc: 'unit-1' }, unitOwner: ME, sending: false, lastPublishedAt: 0 })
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
    const id = await reports().report(input())
    const [effort] = sent('search_efforts')
    const asked = (table: string) => server.asked.find((a) => a.table === table && a.method === 'POST')!
    expect(asked('search_efforts')).toMatchObject({ query: expect.stringContaining('on_conflict=incident_id,client_id'), prefer: expect.stringContaining('ignore-duplicates') })
    expect(effort).toMatchObject({
      incident_id: 'inc', client_id: id, kind: 'area', status: 'counted', source: 'navmate', result: 'negative', recorded_by: ME,
      resource_id: 'unit-1', assignment_id: task().id, start_time: started, percent_completed: 75, result_notes: 'low light',
      details: { crew_very_tired: true, recorded_from: 'crew_report', label: 'A-1' },
    })
    expect((effort.geometry as { coordinates: number[][][] }).coordinates[0]).toHaveLength(4)
    // The chance of detection is not the crew's to give.
    expect(effort).not.toHaveProperty('pod')
    expect(effort).not.toHaveProperty('sweep_width_nm')
    const [event] = sent('field_events')
    expect(asked('field_events')).toMatchObject({ query: expect.stringContaining('on_conflict=client_id'), prefer: expect.stringContaining('ignore-duplicates') })
    expect(event).toMatchObject({ event_type: 'assignment_complete', severity: 'info', description: 'Searched, nothing found · A-1 · 75 % searched · crew very tired · low light' })
    expect((event.extras as { search_report: Body }).search_report.client_id).toBe(id)
    await vi.waitFor(() => expect(changes('field_assignments').at(-1)).toMatchObject({ status: 'negative', percent_completed: 75, crew_tired: true, result_note: 'low light' }))
    expect(reports()).toMatchObject({ pending: [], failed: [], received: [{ id, title: 'A-1', percentCompleted: 75 }] })
    expect(reports().received[0]).not.toHaveProperty('logOnly')
    expect(useAssignments.getState().startedAt).toEqual({})
  })

  it('uses the track command drew when there is one, and leaves the place open when there is nothing', async () => {
    const line = 'Start at the jetty\n@track: {"type":"LineString","coordinates":[[-94.8,29.3],[-94.7,29.3]]}'
    await reports().report(input({ task: task({ instructions: line, track_spacing_m: 926, target_speed_kts: 8 }) }))
    expect(sent('search_efforts')[0]).toMatchObject({
      kind: 'planned_pattern', geometry: { type: 'LineString', coordinates: [[-94.8, 29.3], [-94.7, 29.3]] },
      track_spacing_nm: 0.5, search_speed_knots: 8, status: 'counted',
    })
    await reports().report(input({ task: task({ id: 'b', segment_geom: null }) }))
    expect(sent('search_efforts')[1]).toMatchObject({ kind: null, geometry: null, status: 'draft' })
  })

  it('waits out of signal, then goes once', async () => {
    phone(false)
    const id = await reports().report(input())
    expect(server.asked).toHaveLength(0)
    expect(unsent().waiting).toEqual({ 'search reports': 1, 'assignment updates': 1 })
    expect(reports().received).toEqual([])
    phone(true)
    // The first answer is lost on the way back: sent again, same ids.
    let lost = true
    server.answer = (a) => (a.table === 'search_efforts' && lost ? ((lost = false), new TypeError('Failed to fetch')) : undefined)
    await reports().flush()
    expect(reports().pending).toHaveLength(1)
    await reports().flush()
    await reports().flush()
    expect(sent('search_efforts').map((r) => r.client_id)).toEqual([id, id])
    expect(sent('field_events')).toHaveLength(1)
    expect(reports()).toMatchObject({ pending: [], received: [{ id }] })
  })

  it('what got through is not sent again with the rest', async () => {
    server.answer = (a) => (a.table === 'field_events' ? { status: 503, body: '<html>Bad gateway</html>' } : undefined)
    const id = await reports().report(input())
    await reports().flush()
    expect(sent('search_efforts')).toHaveLength(1)
    expect(sent('field_events')).toHaveLength(2)
    server.answer = () => undefined
    await reports().flush()
    expect(sent('search_efforts')).toHaveLength(1)
    expect(new Set(sent('field_events').map((e) => e.client_id)).size).toBe(1)
    expect(reports().received).toMatchObject([{ id }])
  })

  it('before the database update: the entry carries the whole report, the task reads complete, and the crew is told', async () => {
    server.answer = (a) =>
      a.table === 'search_efforts' ? no('PGRST204', "Could not find the 'client_id' column of 'search_efforts' in the schema cache")
        : a.method === 'PATCH' && (a.body as Body).status === 'negative' ? no('PGRST204', "Could not find the 'completed_at' column of 'field_assignments' in the schema cache") : undefined
    const id = await reports().report(input())
    expect(sent('field_events')).toHaveLength(1)
    expect((sent('field_events')[0].extras as { search_report: object }).search_report).toMatchObject({ kind: 'area', percent_completed: 75 })
    expect(reports()).toMatchObject({ pending: [], failed: [], received: [{ id, logOnly: true }] })
    await vi.waitFor(() => expect(changes('field_assignments').at(-1)).toEqual({ status: 'complete' }))
    await vi.waitFor(() => expect(useAssignments.getState().byIncident.inc[0].status).toBe('complete'))
  })

  it('says so when the server refuses it, keeps it, and sends it again when asked', async () => {
    server.answer = (a) => (a.table === 'field_events' || a.table === 'search_efforts' ? no('23514', 'violates check constraint') : undefined)
    const id = await reports().report(input())
    await reports().flush()
    await reports().flush()
    expect(reports()).toMatchObject({ pending: [], received: [] })
    expect(unsent().refused).toEqual([
      { kind: 'search reports', items: [{ what: 'Searched, nothing found: "A-1"', reason: expect.stringMatching(/does not take one of the values/) }] },
    ])
    const n = server.asked.length
    await reports().flush()
    expect(server.asked).toHaveLength(n)
    server.answer = () => undefined
    await reports().retryFailed()
    expect(reports()).toMatchObject({ pending: [], failed: [], received: [{ id }] })
  })

  it('the entry alone is enough: command reads the report from it', async () => {
    server.answer = (a) => (a.table === 'search_efforts' ? no('23514', 'violates check constraint') : undefined)
    const id = await reports().report(input())
    expect(reports()).toMatchObject({ pending: [], failed: [], received: [{ id }] })
  })

  it('a crew that is not on the incident yet: kept and said, never "received", and sent once it is', async () => {
    const asked: string[] = []
    let on = false
    useIncidents.setState({ ensureParticipant: async (id: string) => { asked.push(id); return on } })
    // The entry is taken from any account, and marked by the database as from outside.
    server.answer = (a) => (a.table === 'search_efforts' && !on ? outside : undefined)
    const id = await reports().report(input())
    // Another report, on a search the crew is on, is not held up by it.
    const others = () => server.asked.filter((a) => a.table === 'search_efforts' && (a.body as Body).incident_id === 'inc-2')
    server.answer = (a) => (a.table === 'search_efforts' && !on && (a.body as Body).incident_id === 'inc' ? outside : undefined)
    await reports().report(input({ task: task({ id: 't2', incident_id: 'inc-2' }) }))
    expect(others()).toHaveLength(1)
    for (let i = 0; i < 6; i += 1) await reports().flush()
    expect(asked).toContain('inc')
    expect(reports().failed).toEqual([])
    expect(reports().received.map((r) => r.id)).not.toContain(id)
    expect(reports().pending).toMatchObject([{ id, held: expect.stringMatching(/not on this search/) }])
    expect(unsent().waiting).toMatchObject({ 'search reports': 1 })
    on = true
    await reports().flush()
    expect(reports().pending).toEqual([])
    expect(reports().received[0].id).toBe(id)
    // The entry had gone the first time.
    expect(sent('field_events')).toHaveLength(2)
  })

  it('one that is held can be put away by the crew; one on its way cannot', async () => {
    useIncidents.setState({ ensureParticipant: async () => false })
    phone(false)
    const id = (await reports().report(input()))!
    reports().dismiss(id)
    expect(reports().pending).toHaveLength(1)
    phone(true)
    server.answer = (a) => (a.table === 'search_efforts' ? no('42501', 'an observer reads searches and does not add them', 403) : undefined)
    await reports().flush()
    expect(reports().pending[0].held).toBe('an observer reads searches and does not add them')
    reports().dismiss(id)
    expect(reports().pending).toHaveLength(0)
  })

  it.each<[string, () => Reply]>([
    ['the phone shows signal and nothing gets through', () => new TypeError('Failed to fetch')],
    ['the server is down', () => ({ status: 502, body: '<html>502 Bad Gateway</html>' })],
    ['too many requests', () => ({ status: 429, body: { message: 'Too many requests' } })],
    ['the sign-in has run out', () => no('PGRST303', 'JWT expired', 401)],
    ['the database is busy', () => no('57014', 'canceling statement due to statement timeout', 500)],
  ])('%s: the report waits, however often it is tried', async (_, reply) => {
    server.answer = reply
    const id = await reports().report(input())
    for (let i = 0; i < 6; i += 1) await reports().flush()
    expect(reports()).toMatchObject({ failed: [], received: [], pending: [{ id }] })
    server.answer = () => undefined
    await reports().flush()
    expect(reports()).toMatchObject({ pending: [], received: [{ id }] })
  })

  it('a sign-in that has run out: the crew can still report, and it goes when it is renewed', async () => {
    useAuth.setState({ user: { id: ME } as never })
    const signedIn = vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: null }, error: null } as never)
    const id = await reports().report(input())
    expect(id).toBeTruthy()
    await reports().flush()
    expect(writes()).toEqual([])
    expect(reports().pending).toMatchObject([{ id }])
    signedIn.mockRestore()
    await reports().flush()
    expect(reports()).toMatchObject({ pending: [], received: [{ id }] })
  })
})

describe('whose it is, and which search it belongs to', () => {
  it('is gone from the next person\'s phone, never sent as theirs, and comes back with its owner', async () => {
    phone(false)
    const id = await reports().report(input())
    await reports().report(onSegment())
    useSearchReports.setState({ received: [{ id: 'old', incidentId: 'inc', title: 'x', result: 'negative', percentCompleted: 100, at: '', receivedAt: '' }] })
    useAuth.setState({ user: { id: OTHER } as never })
    phone(true)
    await reports().load()
    expect(reports()).toMatchObject({ ownerId: OTHER, pending: [], failed: [], received: [] })
    const signedIn = vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({ data: { session: { user: { id: OTHER } } }, error: null } as never)
    await flushAll()
    expect(sent('search_efforts')).toEqual([])
    expect(changes('search_areas')).toEqual([])
    signedIn.mockRestore()

    // The owner again: nothing but the sync loop, no new report needed.
    useAuth.setState({ user: { id: ME } as never })
    await flushAll()
    expect(sent('search_efforts').map((r) => [r.client_id, r.recorded_by])).toEqual([[id, ME], [expect.any(String), ME]])
    expect(changes('search_areas')).toMatchObject([{ status: 'negative', searched_by: ME }])
  })

  it('goes to the search its task belongs to, whichever one is open by then', async () => {
    await reports().report(input({ incidentId: 'the-next-search' }))
    expect(sent('search_efforts')[0].incident_id).toBe('inc')
    expect(sent('field_events')[0].incident_id).toBe('inc')
    expect(reports().received[0].incidentId).toBe('inc')
  })

  it('waits for a search opened out of signal', async () => {
    useIncidents.setState({ pending: [{ kind: 'create', incident: { id: 'inc', created_at: '' } as never }] })
    server.answer = (a) => (a.table === 'incidents' ? new TypeError('Load failed') : undefined)
    const id = await reports().report(input())
    expect(sent('search_efforts')).toEqual([])
    expect(reports().pending).toMatchObject([{ id }])
    useIncidents.setState({ pending: [] })
    await reports().flush()
    expect(reports().received).toMatchObject([{ id }])
  })

  it('is on the phone before anything is sent, so an update or a restart loses nothing', async () => {
    let onDisk = ''
    server.answer = (a: Asked) => {
      if (a.table === 'search_efforts') onDisk ||= localStorage.getItem('navmate.searchreports.v1') ?? ''
      return undefined
    }
    const id = await reports().report(input())
    expect(JSON.parse(onDisk).state).toMatchObject({ ownerId: ME, pending: [{ id, effort: { percent_completed: 75 }, event: { severity: 'info' } }] })
    // The app opened again from what is stored.
    localStorage.setItem('navmate.searchreports.v1', onDisk)
    await useSearchReports.persist.rehydrate()
    expect(reports().pending).toMatchObject([{ id }])
  })
})

describe('what the task then reads', () => {
  it('"found" by the same crew stands when the database keeps it', async () => {
    // Two phones on one boat: the other one has said "found" already.
    server.answer = (a) => (a.table === 'field_assignments' && a.method === 'PATCH' ? { status: 200, body: [{ id: task().id, status: 'found' }] } : undefined)
    await reports().report(input())
    await vi.waitFor(() => expect(useAssignments.getState().pending).toEqual([]))
    expect(useAssignments.getState().byIncident.inc[0].status).toBe('found')
  })

  it('a step tapped out of signal carries the time it was tapped, or goes without it before the update', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-24T12:00:00Z'), toFake: ['Date'] })
    try {
      phone(false)
      await useAssignments.getState().setStatus(task(), 'searching')
      vi.setSystemTime(new Date('2026-09-24T12:30:00Z'))
      phone(true)
      await useAssignments.getState().flush()
      expect(changes('field_assignments')).toEqual([{ status: 'searching', started_at: '2026-09-24T12:00:00.000Z' }])

      server.reset()
      server.answer = (a) => (a.method === 'PATCH' && 'started_at' in (a.body as Body) ? no('PGRST204', "Could not find the 'started_at' column") : undefined)
      useAssignments.setState({ pending: [{ id: 'task-1', incident_id: 'inc', status: 'searching', at: '2026-09-24T12:00:00.000Z' }] })
      await useAssignments.getState().flush()
      expect(changes('field_assignments').at(-1)).toEqual({ status: 'searching' })
      expect(useAssignments.getState()).toMatchObject({ pending: [], failed: [] })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('found', () => {
  it('goes as critical, with where the crew was', async () => {
    const at = '2026-09-24T12:00:00.000Z'
    await reports().report(input({ result: 'positive', percentCompleted: null, crewTired: false, note: '', position: { lat: 29.35, lon: -94.75, at, accuracyM: 6 } }))
    expect(sent('field_events')[0]).toMatchObject({ event_type: 'subject_found', severity: 'critical', lat: 29.35, lng: -94.75, description: 'Found · A-1' })
    expect((sent('search_efforts')[0].details as { found: object }).found).toEqual({ lat: 29.35, lng: -94.75, at, accuracy_m: 6 })
    await vi.waitFor(() => expect(changes('field_assignments').at(-1)!.status).toBe('found'))
  })

  it('without a position none is made up', async () => {
    await reports().report(input({ result: 'positive', percentCompleted: null, crewTired: false, note: '' }))
    expect(sent('field_events')[0]).toMatchObject({ lat: null, lng: null })
    expect(sent('search_efforts')[0].details).not.toHaveProperty('found')
  })
})

describe('a river segment', () => {
  it('files the search before the mark, under the id command works out from the mark', async () => {
    const id = await reports().report(onSegment())
    await vi.waitFor(() => expect(useSearchAreas.getState().pendingMarks).toHaveLength(0))
    expect(writes()).toEqual(['search_efforts', 'field_events', 'search_areas'])
    const [mark] = changes('search_areas')
    expect(mark).toMatchObject({ status: 'negative', searched_by: ME })
    expect(id).toBe(stableId('river', 'seg-1', Date.parse(mark.searched_at as string)))
    expect(sent('search_efforts')[0]).toMatchObject({
      kind: 'river_segment', client_id: id, search_area_id: 'seg-1', details: { along_start_m: 800, along_end_m: 1600 },
    })
    expect(reports().received[0].id).toBe(id)
  })

  it('a mark waits for its report, whoever else syncs', async () => {
    phone(false)
    await reports().report(onSegment())
    phone(true)
    await useSearchAreas.getState().flushMarks()
    expect(changes('search_areas')).toHaveLength(0)
    await reports().flush()
    expect(writes()).toEqual(['search_efforts', 'field_events', 'search_areas'])
  })

  it('a report the server refuses does not hold the mark back for ever', async () => {
    server.answer = (a) => (a.table === 'field_events' || a.table === 'search_efforts' ? no('23514', 'violates check constraint') : undefined)
    await reports().report(onSegment())
    for (let i = 0; i < 3; i += 1) await reports().flush()
    expect(reports().failed).toHaveLength(1)
    expect(changes('search_areas')).toHaveLength(1)
  })

  it('a refused mark is told and can be sent again', async () => {
    server.answer = (a) => (a.table === 'search_areas' ? { status: 200, body: [] } : undefined)
    await reports().report(onSegment())
    await vi.waitFor(() => expect(useSearchAreas.getState().failedMarks).toHaveLength(1))
    server.answer = () => undefined
    await useSearchAreas.getState().retryFailed()
    expect(useSearchAreas.getState()).toMatchObject({ pendingMarks: [], failedMarks: [] })
  })
})

describe('the shared track says when the crew is searching', () => {
  const fix = (t: number) => ({ lat: 29.3, lon: -94.8, speed: 3, heading: 0, accuracy: 5, altitude: null, timestamp: t }) as Fix
  const tracks = () => (sent('asset_tracks') as unknown as Body[][]).flat()
  it('a crew that has said nothing is not reported as "not searching": command may have set it by radio', async () => {
    expect(searchingNow('inc', ME, 'unit-1')).toEqual({ searching: null, assignmentId: null })
    await useIncidentShare.getState().publish(fix(Date.now()), 'inc')
    expect(tracks()[0]).not.toHaveProperty('extras')
    // Under way is something the crew said.
    await useAssignments.getState().setStatus(task(), 'en_route')
    expect(searchingNow('inc', ME, 'unit-1').searching).toBe(false)
  })

  it('from the task, only while it is being searched', async () => {
    const t = Date.now()
    await useIncidentShare.getState().publish(fix(t), 'inc')
    await useAssignments.getState().setStatus(task(), 'searching')
    useIncidentShare.setState({ lastPublishedAt: 0 })
    await useIncidentShare.getState().publish(fix(t + 15000), 'inc')
    await reports().report(input())
    useIncidentShare.setState({ lastPublishedAt: 0 })
    await useIncidentShare.getState().publish(fix(t + 30000), 'inc')
    expect(tracks().map((r) => [(r.extras as { searching: boolean } | undefined)?.searching, r.assignment_id])).toEqual([
      [undefined, null], [true, task().id], [false, null],
    ])
  })

  it('and from a river segment this crew started, out of signal too', async () => {
    phone(false)
    await useSearchAreas.getState().markSegment(segment(), 'in_progress')
    expect(searchingNow('inc', ME, 'unit-1')).toEqual({ searching: true, assignmentId: null })
    await reports().report(onSegment())
    expect(searchingNow('inc', ME, 'unit-1').searching).toBe(false)
    // Another crew's segment is not this crew's search.
    useSearchAreas.setState({ byIncident: { inc: [segment({ status: 'in_progress' })] }, pendingMarks: [], startedAt: {} })
    expect(searchingNow('inc', ME, 'unit-1').searching).toBeNull()
  })

  it('since when it is searching goes with the person, and comes back with them', async () => {
    phone(false)
    await useAssignments.getState().setStatus(task(), 'searching')
    await useSearchAreas.getState().markSegment(segment(), 'in_progress')
    const since = [useAssignments.getState().startedAt, useSearchAreas.getState().startedAt]
    const load = async (id: string) => {
      useAuth.setState({ user: { id } as never })
      await useAssignments.getState().load('inc')
      await useSearchAreas.getState().load('inc')
      return [useAssignments.getState().startedAt, useSearchAreas.getState().startedAt]
    }
    expect(await load(OTHER)).toEqual([{}, {}])
    expect(await load(ME)).toEqual(since)
  })
})
