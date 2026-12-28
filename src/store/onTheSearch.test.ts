import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked } from '@/test/fakeServer'
import { sendBeforeLeaving } from '@/lib/syncAll'
import type { Incident } from '@/lib/types'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useSarRecords } from './useSarRecords'
import { useTeams } from './useTeams'
import { useWaypoints } from './useWaypoints'

/** What a crew sends to a search it is on, is not on, and is about to leave. */
const at = '2026-12-01T10:00:00.000Z'
const denied = { status: 403, body: { code: '42501', message: 'new row violates row-level security policy', details: null, hint: null } }
const incident = (over: Partial<Incident> = {}) =>
  ({ id: 'inc', client_id: 'inc', team_id: 'team', incident_number: 'INC-1', status: 'active', lkp_lat: 29.5, lkp_lng: -94.8, created_by: 'other', created_at: at, ...over }) as Incident
const waypoint = (id: string, incident_id: string | null = 'inc') =>
  ({ kind: 'create', waypoint: { id, user_id: ME, team_id: null, incident_id, name: id, lat: 29, lon: -94, note: '', photos: [], created_at: at } }) as never
const clue = (id: string) =>
  ({ kind: 'create', record: { id, client_id: id, user_id: ME, team_id: null, incident_id: 'inc', kind: 'clue', lat: 1, lon: 2, recorded_at: at, payload: {}, note: '' } }) as never

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  useAuth.setState({ user: { id: ME } as never })
  const empty = { cache: [], pending: [], failed: [], syncing: false, ownerId: ME }
  useWaypoints.setState(empty)
  useSarRecords.setState(empty)
  useIncidents.setState({ ...empty, cache: [incident()], currentIncidentId: 'inc' })
  useTeams.setState({ activeTeamId: 'team' })
})

describe('an incident sent twice', () => {
  it('does not write over the one command has changed since', async () => {
    const table = new Map<string, Record<string, unknown>>()
    let lost = true
    // The database's own two behaviours on a known id: write over it, or leave it.
    server.answer = (a: Asked) => {
      if (a.table !== 'incidents' || a.method !== 'POST') return undefined
      const row = a.body as Record<string, unknown>
      const id = String(row.id)
      if (!table.has(id)) table.set(id, row)
      else if (!/ignore-duplicates/.test(a.prefer)) table.set(id, { ...table.get(id), ...row })
      if (lost) {
        lost = false
        return new TypeError('Failed to fetch')
      }
      return { status: 201, body: [] }
    }
    useIncidents.setState({ cache: [], pending: [{ kind: 'create', incident: incident({ id: 'new', created_by: ME }) }] })
    await useIncidents.getState().flush()
    expect(useIncidents.getState().pending).toHaveLength(1)
    // Its answer was lost, but it is in. Command moves the position and closes it.
    table.set('new', { ...table.get('new'), status: 'closed', lkp_lat: 29.9 })
    await useIncidents.getState().flush()
    expect(useIncidents.getState().pending).toEqual([])
    expect(table.get('new')).toMatchObject({ status: 'closed', lkp_lat: 29.9 })
  })
})

describe('refused because the crew is not on the search', () => {
  it('a team member is put on it and the same thing goes through', async () => {
    let on = false
    server.answer = (a) => {
      if (a.table === 'rpc/navmate_join_incident') {
        on = true
        return { status: 200, body: '"joined"' }
      }
      return a.table === 'waypoints' && !on ? denied : undefined
    }
    useWaypoints.setState({ pending: [waypoint('w1')] })
    await useWaypoints.getState().flush()
    expect(useWaypoints.getState().pending).toEqual([])
    expect(useWaypoints.getState().failed).toEqual([])
    expect(server.sent('waypoints')).toHaveLength(2)
  })

  it.each([
    ['waypoints', () => useWaypoints.setState({ pending: [waypoint('w1')] }), () => useWaypoints.getState()],
    ['clues and records', () => useSarRecords.setState({ pending: [clue('r1')] }), () => useSarRecords.getState()],
  ] as const)('%s: still refused, it says so and keeps the work', async (_, put, store) => {
    server.answer = (a) =>
      a.table === 'rpc/navmate_join_incident' ? { status: 200, body: '"not_found"' } : a.method === 'POST' ? denied : undefined
    put()
    for (let i = 0; i < 3; i++) await store().flush()
    expect(store().failed).toMatchObject([{ reason: 'You are not on this search. Join it again, then send this again.' }])
  })

  it('a waypoint of no search does not blame a search', async () => {
    server.answer = (a) => (a.table === 'waypoints' ? denied : undefined)
    useWaypoints.setState({ pending: [waypoint('w1', null)] })
    for (let i = 0; i < 3; i++) await useWaypoints.getState().flush()
    expect(useWaypoints.getState().failed).toMatchObject([{ reason: 'You are not allowed to save this there.' }])
    expect(server.asked.some((a) => a.table === 'rpc/navmate_join_incident')).toBe(false)
  })
})

describe('leaving a search', () => {
  it('sends what is waiting first', async () => {
    useWaypoints.setState({ pending: [waypoint('w1')] })
    useSarRecords.setState({ pending: [clue('r1')] })
    expect(await sendBeforeLeaving()).toBeNull()
    expect(await useIncidents.getState().leaveIncident('inc')).toBe(true)
    const order = server.asked.filter((a) => a.method === 'POST').map((a) => a.table)
    expect(order.indexOf('waypoints')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('sar_records')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('rpc/navmate_leave_incident')).toBeGreaterThan(Math.max(order.indexOf('waypoints'), order.indexOf('sar_records')))
  })

  it('names what could not be sent, so the crew can decide', async () => {
    server.answer = (a) => (a.table === 'waypoints' ? new TypeError('Failed to fetch') : undefined)
    useWaypoints.setState({ pending: [waypoint('w1'), waypoint('w2')] })
    expect(await sendBeforeLeaving()).toBe('2 waypoints')
  })

  it('with no signal only this phone has left, and that is what it answers', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    expect(await useIncidents.getState().leaveIncident('inc')).toBe(false)
    expect(useIncidents.getState().currentIncidentId).toBeNull()
    expect(server.asked).toEqual([])
  })
})
