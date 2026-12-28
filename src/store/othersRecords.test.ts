import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import { adoptLkp, adoptOwn, untaggedFor } from '@/lib/adopt'
import { currentMarkers, ownMarkerRow } from '@/lib/markers'
import { mayChange } from '@/lib/mayChange'
import type { DriftMarkerPayload, SarRecord } from '@/lib/types'
import { useAuth } from './useAuth'
import { useSarRecords } from './useSarRecords'
import { useTeams } from './useTeams'
import { useVessels } from './useVessels'
import { useWaypoints } from './useWaypoints'

/**
 * The records of other crews on the same team. The database lets only the
 * crew that made one, or a team admin, change it, and answers anyone else
 * with "success, nothing changed".
 */
const MATE = '99999999-9999-4999-8999-999999999999'
const at = '2026-08-01T10:00:00.000Z'
const record = (id: string, user_id: string, over: object = {}) =>
  ({ id, client_id: id, user_id, team_id: 't', incident_id: null, kind: 'lkp', lat: 1, lon: 2, recorded_at: at, payload: {}, note: '', created_at: at, updated_at: at, ...over }) as unknown as SarRecord
const owners: Record<string, string> = {}

const role = (r: 'owner' | 'admin' | 'member' | null) =>
  useTeams.setState({
    teams: [{ id: 't' }] as never,
    activeTeamId: 't',
    members: r ? ([{ user_id: ME, team_id: 't', role: r }] as never) : [],
  })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  for (const k of Object.keys(owners)) delete owners[k]
  server.answer = (a) => {
    if (a.method !== 'PATCH') return undefined
    const id = /id=eq\.([^&]*)/.exec(a.query)![1]
    return { status: 200, body: owners[id] && owners[id] !== ME ? [] : [{ id }] }
  }
  useAuth.setState({ user: { id: ME } as never })
  role('member')
  const empty = { cache: [], pending: [], failed: [], syncing: false, ownerId: ME }
  useSarRecords.setState(empty)
  useVessels.setState(empty)
  useWaypoints.setState(empty)
})

describe('a change the database does not make', () => {
  it('a clue of another crew: said at once, with the reason, not lost without a word', async () => {
    owners.c = MATE
    useSarRecords.setState({ cache: [record('c', MATE, { kind: 'clue' })] })
    await useSarRecords.getState().updateRecord('c', { note: 'shoe' })
    expect(useSarRecords.getState().pending).toEqual([])
    expect(useSarRecords.getState().failed).toMatchObject([{ reason: expect.stringContaining('Another crew recorded this') }])
  })

  it('a waypoint of another crew', async () => {
    owners.w = MATE
    useWaypoints.setState({ cache: [{ id: 'w', user_id: MATE, team_id: 't', name: 'Dock', photos: [], created_at: at } as never] })
    await useWaypoints.getState().attachToIncident('w', 'inc')
    expect(useWaypoints.getState().failed).toHaveLength(1)
  })

  it('a team boat: this phone plans on the corrected draft, and says it is not shared', async () => {
    owners.b = MATE
    useVessels.setState({ cache: [{ id: 'b', user_id: MATE, team_id: 't', name: 'Boat 2', draft_m: 0.5 } as never] })
    await useVessels.getState().updateVessel('b', { draft_m: 1.4 })
    expect(useVessels.getState().failed).toMatchObject([{ reason: expect.stringMatching(/admin.*this phone only/) }])
    expect(useVessels.getState().visible()[0].draft_m).toBe(1.4)
  })
})

describe('what a crew may change', () => {
  const theirs = { user_id: MATE, team_id: 't' }
  it.each([
    ['their own', { user_id: ME, team_id: 't' }, 'member', true],
    ['a teammate\'s, as a member', theirs, 'member', false],
    ['a teammate\'s, as an admin', theirs, 'admin', true],
    ['a teammate\'s, role not known', theirs, null, true],
    ['a stranger\'s own', { user_id: MATE, team_id: null }, 'admin', false],
    ['of a team they are not on', { user_id: MATE, team_id: 'other' }, 'owner', false],
  ] as const)('%s', (_what, row, r, yes) => {
    role(r)
    expect(mayChange(row)).toBe(yes)
  })

  it('out of signal after a restart the teams are not known: the server decides', () => {
    useTeams.setState({ teams: [], members: [], activeTeamId: 't' })
    expect(mayChange(theirs)).toBe(true)
  })
})

describe('a search opened after something was logged', () => {
  it('each phone puts its own crew\'s records on it, and none are refused', async () => {
    owners.theirs = MATE
    const old = { created_at: '2026-07-20T10:00:00Z' }
    const lastSeen = { recorded_at: '2026-07-20T10:00:00Z' }
    useSarRecords.setState({
      cache: [record('mine', ME, lastSeen), record('theirs', MATE), record('old', ME, old), record('old clue', ME, { kind: 'clue', recorded_at: old.created_at }), record('private', ME, { team_id: null })],
    })
    expect(await adoptOwn({ id: 'inc', team_id: 't', created_at: '2026-08-01T11:00:00Z' })).toBe(1)
    const tagged = useSarRecords.getState().visible().filter((r) => r.incident_id === 'inc')
    expect(tagged.map((r) => r.id)).toEqual(['mine'])
    expect(useSarRecords.getState().failed).toEqual([])
  })

  it('the time in the water is kept, whichever of the two was told it', async () => {
    const said = '2026-08-01T10:30:00.000Z'
    const water = () => (useSarRecords.getState().visible()[0].payload as { time_in_water?: string }).time_in_water
    // Typed with the position; the wizard was told neither.
    const typed = record('typed', ME, { payload: { source: 'gps', time_in_water: said } })
    expect(await adoptLkp({ lkp_lat: null, incident_time: null }, typed)).toEqual({
      lkp_lat: 1, lkp_lng: 2, lkp_time: at, lkp_source: 'field_gps', incident_time: said,
    })
    // Told to the wizard only: last seen on deck at 10:00, in the water at 10:30.
    const blank = record('blank', ME)
    useSarRecords.setState({ cache: [blank] })
    expect(await adoptLkp({ lkp_lat: null, incident_time: said }, blank)).toMatchObject({ incident_time: said })
    expect(water()).toBe(said)
    // The wizard gave a position of its own: the record does not replace it.
    expect(await adoptLkp({ lkp_lat: 5, incident_time: null }, blank)).toBeNull()
  })

  it('what belonged to a search command removed, a test for example, never goes on the next one', async () => {
    useSarRecords.setState({ cache: [record('of the test', ME, { incident_id: 'test' }), record('before any search', ME)] })
    // Command threw the test away: the database keeps the records, without a search.
    const now = [record('of the test', ME), record('before any search', ME)]
    server.answer = (a) => (a.method === 'GET' && a.table === 'sar_records' ? { status: 200, body: now } : { status: 200, body: [{ id: 'x' }] })
    await useSarRecords.getState().load()
    // What the new search takes its own last known position from.
    expect(untaggedFor({ team_id: 't', created_at: '2026-08-01T11:00:00Z' }, useSarRecords.getState().visible()).map((r) => r.id)).toEqual(['before any search'])
    expect(await adoptOwn({ id: 'real', team_id: 't', created_at: '2026-08-01T11:00:00Z' })).toBe(1)
    const on = () => useSarRecords.getState().visible().filter((r) => r.incident_id === 'real').map((r) => r.id)
    expect(on()).toEqual(['before any search'])
    // Also after the list was read again.
    await useSarRecords.getState().load()
    await adoptOwn({ id: 'real', team_id: 't', created_at: '2026-08-01T11:00:00Z' })
    expect(on()).not.toContain('of the test')
  })
})

describe('a drift marker one boat drops and another picks up', () => {
  const deploy = { lat: 1, lon: 2, time: at }
  const sample = (time: string) => ({ lat: 1, lon: 2, time, set_deg: 90, drift_kts: 1, distance_nm: 1, hours: 1 })
  const marker = record('m', MATE, { kind: 'drift_marker', payload: { marker_type: 'orange', deploy, samples: [sample('2026-08-01T10:30:00Z')] } })
  const retrieve = { lat: 1.1, lon: 2, time: '2026-08-01T11:30:00Z' }

  it('the pick-up is this crew\'s own row, complete for command, and one marker on screen', async () => {
    expect(ownMarkerRow([marker], marker, mayChange)).toBeNull()
    const mine = record('mine', ME, { ...marker, id: 'mine', user_id: ME, payload: { ...(marker.payload as object), of: 'm', retrieve, set_deg: 90, drift_kts: 6 } })
    const shown = currentMarkers([mine, marker])
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ id: 'm', payload: { deploy, retrieve, drift_kts: 6 } })
    // The next reading goes into that same row.
    expect(ownMarkerRow([mine, marker], shown[0], mayChange)?.id).toBe('mine')
  })

  it('readings of both crews are kept, in order', () => {
    const p = marker.payload as DriftMarkerPayload
    const mine = record('mine', ME, { kind: 'drift_marker', payload: { ...p, of: 'm', samples: [...p.samples!, sample('2026-08-01T11:00:00Z')] } })
    const theirsLater = { ...marker, payload: { ...p, samples: [...p.samples!, sample('2026-08-01T11:10:00Z')] } }
    const [one] = currentMarkers([mine, theirsLater])
    expect((one.payload as DriftMarkerPayload).samples!.map((s) => s.time.slice(11, 16))).toEqual(['10:30', '11:00', '11:10'])
    expect((one.payload as DriftMarkerPayload).retrieve).toBeUndefined()
  })
})

describe('the team roster', () => {
  it.each(['setRole', 'removeMember'] as const)('%s by somebody who is no longer an admin says so', async (what) => {
    server.answer = (a) => (a.table === 'team_members' && a.method !== 'GET' ? { status: 200, body: [] } : undefined)
    const { error } = await useTeams.getState()[what]('t', MATE, 'admin')
    expect(error).toMatch(/not an admin/)
  })

  it('and says nothing when it worked', async () => {
    server.answer = (a) => (a.table === 'team_members' && a.method !== 'GET' ? { status: 200, body: [{ user_id: MATE }] } : undefined)
    expect(await useTeams.getState().setRole('t', MATE, 'admin')).toEqual({})
  })
})
