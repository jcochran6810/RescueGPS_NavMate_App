import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import { useAlerts } from './useAlerts'
import { useIncidents } from './useIncidents'
import { useIncidentShare } from './useIncidentShare'

/**
 * This boat's positions, on their way to command. A search command removed,
 * or one that is not on the server yet, must not stop the positions of the
 * search the crew is on now; and the crew must be told when they do not get
 * there.
 */
const T0 = Date.parse('2026-08-01T10:00:00Z')
const fix = (incident_id: string, n: number) => ({
  client_id: `${ME}:${incident_id}:${n}`, user_id: ME, incident_id, asset_id: null, lat: 1, lng: 2, heading_deg: null,
  speed_mps: null, accuracy_m: null, altitude_m: null, recorded_at: new Date(T0 + n * 15_000).toISOString(), provider: 'navmate',
})
const incident = (id: string) =>
  ({ id, client_id: id, incident_number: `INC-${id}`, team_id: null, incident_type: 'person_overboard', incident_name: id, status: 'active', created_by: ME, created_at: '2026-08-01T09:00:00Z', updated_at: '2026-08-01T09:00:00Z' }) as never

type Row = { incident_id: string | null; client_id: string; recorded_at: string }
const rows = (a: Asked) => a.body as Row[]
const got = () => (server.sent('asset_tracks') as Row[][]).flat()

/** The database: these incidents exist, and one bad row refuses the whole request. */
const database = (...exist: string[]) => (a: Asked): Reply | undefined => {
  if (a.table === 'asset_tracks' && rows(a).some((r) => r.incident_id !== null && !exist.includes(r.incident_id))) {
    return { status: 409, body: { code: '23503', message: 'insert or update on table "asset_tracks" violates foreign key constraint "asset_tracks_incident_id_fkey"', details: 'Key (incident_id)=(x) is not present in table "incidents".', hint: null } }
  }
  if (a.table === 'incidents' && a.method === 'GET') {
    const id = /id=eq\.([^&]*)/.exec(a.query)?.[1]
    if (id) return { status: 200, body: exist.includes(id) ? [incident(id)] : [] }
  }
  return undefined
}
const accepted: Row[] = []

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  accepted.length = 0
  useAlerts.setState({ list: [], known: {}, muted: true })
  useIncidents.setState({ cache: [incident('old'), incident('now')], pending: [], failed: [], ownerId: ME, currentIncidentId: 'now', syncing: false })
  useIncidentShare.setState({ queue: [], sending: false, refused: {}, sentUpTo: {}, lastError: null, unitIds: {}, unitOwner: ME, lastPublishedAt: 0 })
})
const serve = (...exist: string[]) => {
  const db = database(...exist)
  server.answer = (a) => {
    const no = db(a)
    if (!no && a.table === 'asset_tracks') accepted.push(...rows(a))
    return no
  }
}

describe('positions of more than one search', () => {
  it('a search command removed does not stop the next one, and its own track is kept', async () => {
    serve('now')
    useIncidentShare.setState({ queue: [fix('old', 1), fix('old', 2), fix('now', 3)] })
    await useIncidentShare.getState().flush()
    expect(accepted.filter((r) => r.incident_id === 'now')).toHaveLength(1)
    expect(accepted.filter((r) => r.incident_id === null)).toHaveLength(2)
    expect(useIncidentShare.getState().queue).toEqual([])
  })

  it('the search the crew is on goes first, a long backlog in small requests', async () => {
    serve('old', 'now')
    const many = Array.from({ length: 450 }, (_, i) => fix('old', i))
    useIncidentShare.setState({ queue: [...many, fix('now', 500)] })
    await useIncidentShare.getState().flush()
    const requests = server.sent('asset_tracks') as Row[][]
    expect(requests[0].map((r) => r.incident_id)).toEqual(['now'])
    expect(Math.max(...requests.map((r) => r.length))).toBeLessThanOrEqual(100)
    // Where the boat is now before where it was.
    expect(requests[1].at(-1)!.client_id).toBe(many.at(-1)!.client_id)
    expect(got()).toHaveLength(451)
  })

  it('on a poor link what got through is not sent again', async () => {
    let n = 0
    server.answer = (a) => (a.table === 'asset_tracks' && ++n === 3 ? new TypeError('Load failed') : undefined)
    useIncidentShare.setState({ queue: Array.from({ length: 450 }, (_, i) => fix('now', i)) })
    await useIncidentShare.getState().flush()
    expect(useIncidentShare.getState().queue).toHaveLength(250)
    expect(useIncidentShare.getState().refused).toEqual({})
  })

  it('a search opened out of signal: its positions wait for it, others go', async () => {
    serve('now')
    useIncidents.setState({ pending: [{ kind: 'create', incident: incident('new') }], currentIncidentId: 'new' })
    useIncidentShare.setState({ queue: [fix('new', 1), fix('now', 2)] })
    await useIncidentShare.getState().flush()
    expect(useIncidentShare.getState().queue.map((q) => q.incident_id)).toEqual(['new'])
    expect(useIncidents.getState().currentIncidentId).toBe('new')
    serve('now', 'new')
    useIncidents.setState({ pending: [], cache: [incident('new')] })
    await useIncidentShare.getState().flush()
    expect(accepted.map((r) => r.incident_id)).toContain('new')
  })

  it('a search that refuses this crew is set aside with the reason; the other goes on', async () => {
    server.answer = (a) =>
      a.table === 'asset_tracks' && rows(a)[0].incident_id === 'old'
        ? { status: 403, body: { code: '42501', message: 'row-level security', details: null, hint: null } }
        : undefined
    useIncidentShare.setState({ queue: [fix('old', 1), fix('now', 2)] })
    await useIncidentShare.getState().flush()
    expect(useIncidentShare.getState().queue.map((q) => q.incident_id)).toEqual(['old'])
    expect(useIncidentShare.getState().refused).toEqual({ old: 'You are not allowed to save this there.' })
  })
})

describe('command removed the search the crew is on', () => {
  it('the crew is told, and is not on it any more', async () => {
    serve('old')
    useIncidentShare.setState({ queue: [fix('now', 1)] })
    await useIncidentShare.getState().flush()
    await vi.waitFor(() => expect(useIncidents.getState().currentIncidentId).toBeNull())
    expect(useIncidents.getState().cache.map((i) => i.id)).toEqual(['old'])
    expect(useAlerts.getState().list).toMatchObject([{ title: 'INC-now is no longer there', section: 'incident' }])
  })

  it('the crew is told when command took them off it, though the search itself still answers', async () => {
    let status = 'active'
    const theirs = { ...(incident('now') as object), created_by: 'the-ic' } as never
    server.answer = (a) =>
      a.table === 'incident_participants'
        ? { status: 200, body: { status } }
        : a.table === 'incidents' && a.method === 'GET'
          ? { status: 200, body: theirs }
          : undefined
    useIncidents.setState({ cache: [theirs], currentIncidentId: 'now' })
    await useIncidents.getState().refresh('now')
    expect(useIncidents.getState().currentIncidentId).toBe('now')
    expect(useAlerts.getState().list).toEqual([])
    status = 'removed'
    await useIncidents.getState().refresh('now')
    expect(useIncidents.getState().currentIncidentId).toBeNull()
    expect(useAlerts.getState().list).toMatchObject([{ title: 'You are no longer on INC-now', urgent: true, section: 'incident' }])
    // Joined again, and taken off again later.
    await new Promise((r) => setTimeout(r, 5))
    useIncidents.setState({ cache: [theirs], currentIncidentId: 'now' })
    await useIncidents.getState().refresh('now')
    expect(useAlerts.getState().list).toHaveLength(2)
  })

  it('not when nobody answered, and not for one that is still to be sent', async () => {
    server.answer = () => ({ status: 500, body: { message: 'server error' } })
    await useIncidents.getState().refresh('now')
    expect(useIncidents.getState().currentIncidentId).toBe('now')
    serve()
    useIncidents.setState({ cache: [], pending: [{ kind: 'create', incident: incident('now') }] })
    await useIncidents.getState().refresh('now')
    expect(useIncidents.getState().currentIncidentId).toBe('now')
    expect(useAlerts.getState().list).toEqual([])
  })
})

describe('"not reaching command"', () => {
  it('after two minutes without a newer position at the server, and only then', async () => {
    const { isNotReaching } = await import('./useIncidentShare')
    const s = { queue: [fix('now', 0)], sentUpTo: {} }
    expect(isNotReaching(s, 'now', T0 + 60_000)).toBe(false)
    expect(isNotReaching(s, 'now', T0 + 121_000)).toBe(true)
    // An old gap still being filled is not "now".
    expect(isNotReaching({ ...s, sentUpTo: { now: T0 + 60_000 } }, 'now', T0 + 121_000)).toBe(false)
    expect(isNotReaching({ queue: [], sentUpTo: {} }, 'now', T0 + 999_000)).toBe(false)
    expect(isNotReaching(s, 'other', T0 + 121_000)).toBe(false)
  })
})

describe('a position the receiver did not give', () => {
  const at = (n: number, more: object = {}) =>
    ({ lat: 29 + n / 1000, lon: -94, speed: 5, heading: 90, accuracy: 6, altitude: null, altitudeAccuracy: null, timestamp: T0 + n * 1000, receivedAt: T0 + n * 1000, ...more }) as never

  it('is not reported to command: only where the boat was measured to be', async () => {
    serve('now')
    await useIncidentShare.getState().publish(at(1, { estimate: 'dead-reckoned' }), 'now')
    expect(accepted).toEqual([])
    // And it does not use up the turn of the next real one.
    await useIncidentShare.getState().publish(at(2), 'now')
    expect(accepted).toHaveLength(1)
    expect(accepted[0].recorded_at).toBe(new Date(T0 + 2000).toISOString())
  })

  it('a poor one is marked as poor, beside what the crew is doing', async () => {
    serve('now')
    await useIncidentShare.getState().publish(at(1, { estimate: 'poor', accuracy: 140 }), 'now')
    expect(accepted[0]).toMatchObject({ accuracy_m: 140, extras: { estimate: 'poor' } })
    useIncidentShare.setState({ lastPublishedAt: 0 })
    await useIncidentShare.getState().publish(at(2), 'now')
    expect(accepted[1]).not.toHaveProperty('extras')
  })
})
