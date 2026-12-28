import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import { supabase } from '@/lib/supabase'
import { flushAll, startSyncLoop } from '@/lib/syncAll'
import { discardRefused, inWords, retryRefused, unsent } from '@/lib/unsent'
import { useWaypoints } from './useWaypoints'
import { useSarRecords } from './useSarRecords'
import { useIncidents } from './useIncidents'
import { useVessels } from './useVessels'
import { useHazards } from './useHazards'
import { useCatchPoints } from './useCatchPoints'
import { useMessages } from './useMessages'
import { useAssignments } from './useAssignments'
import { useSearchAreas } from './useSearchAreas'
import { useSearchReports } from './useSearchReports'
import { takeUnsent } from '@/lib/accountStash'
import { useIncidentShare } from './useIncidentShare'

/**
 * No signal is not an answer, and a refusal is one: whatever a phone's
 * browser calls a dropped connection, nothing a crew recorded may be set
 * aside for it. What the server does refuse is kept, with the reason, and can
 * be sent again.
 */

const at = '2026-08-01T10:00:00.000Z'
const waypoint = (id: string, over: object = {}) =>
  ({ id, user_id: ME, team_id: null, incident_id: null, name: id, lat: 1, lon: 2, note: '', photos: [], created_at: at, updated_at: at, ...over }) as never
const record = (id: string, over: object = {}) =>
  ({ id, client_id: id, user_id: ME, team_id: null, incident_id: null, kind: 'lkp', lat: 1, lon: 2, recorded_at: at, payload: {}, note: '', created_at: at, updated_at: at, ...over }) as never
const incident = (id: string) =>
  ({ id, client_id: id, team_id: null, incident_type: 'person_overboard', incident_name: id, status: 'active', created_by: ME, created_at: at, updated_at: at }) as never
const boat = (id: string) => ({ id, created_by: ME, team_id: null, name: id, draft_m: 1, created_at: at, updated_at: at }) as never

/** Each queue the same way: put work in, look at what waits and what was refused. */
interface Queue {
  put: (...ids: string[]) => void
  flush: () => Promise<void>
  waiting: () => string[]
  refused: () => { id: string; reason: string }[]
  retry: () => Promise<void> | undefined
  sent: () => string[]
}
const idOf = (o: object) => (o as { id: string }).id
const kinds: Record<string, Queue> = {
  waypoints: {
    put: (...ids) => useWaypoints.setState({ pending: ids.map((id) => ({ kind: 'create', waypoint: waypoint(id) }) as never) }),
    flush: () => useWaypoints.getState().flush(),
    waiting: () => useWaypoints.getState().pending.map((p) => (p.kind === 'create' ? p.waypoint.id : p.id)),
    refused: () => useWaypoints.getState().failed.map((f) => ({ id: f.op.kind === 'create' ? f.op.waypoint.id : f.op.id, reason: f.reason })),
    retry: () => useWaypoints.getState().retryFailed(),
    sent: () => server.sent('waypoints').map(idOf),
  },
  'clues and records': {
    put: (...ids) => useSarRecords.setState({ pending: ids.map((id) => ({ kind: 'create', record: record(id) }) as never) }),
    flush: () => useSarRecords.getState().flush(),
    waiting: () => useSarRecords.getState().pending.map((p) => (p.kind === 'create' ? p.record.id : p.id)),
    refused: () => useSarRecords.getState().failed.map((f) => ({ id: f.op.kind === 'create' ? f.op.record.id : f.op.id, reason: f.reason })),
    retry: () => useSarRecords.getState().retryFailed(),
    sent: () => server.sent('sar_records').map(idOf),
  },
  incidents: {
    put: (...ids) => useIncidents.setState({ pending: ids.map((id) => ({ kind: 'create', incident: incident(id) }) as never) }),
    flush: () => useIncidents.getState().flush(),
    waiting: () => useIncidents.getState().pending.map((p) => (p.kind === 'create' ? p.incident.id : p.id)),
    refused: () => useIncidents.getState().failed.map((f) => ({ id: f.op.kind === 'create' ? f.op.incident.id : f.op.id, reason: f.reason })),
    retry: () => useIncidents.getState().retryFailed?.(),
    sent: () => server.sent('incidents').map(idOf),
  },
  boats: {
    put: (...ids) => useVessels.setState({ pending: ids.map((id) => ({ kind: 'create', vessel: boat(id) }) as never) }),
    flush: () => useVessels.getState().flush(),
    waiting: () => useVessels.getState().pending.map((p) => (p.kind === 'create' ? p.vessel.id : p.id)),
    refused: () => useVessels.getState().failed.map((f) => ({ id: f.op.kind === 'create' ? f.op.vessel.id : f.op.id, reason: f.reason })),
    retry: () => useVessels.getState().retryFailed?.(),
    sent: () => server.sent('vessels').map(idOf),
  },
  hazards: {
    put: (...ids) => useHazards.setState({ outbox: ids.map((id) => ({ hazard: { id, incident_id: 'inc', reported_by: ME, created_at: at } }) as never) }),
    flush: () => useHazards.getState().flush(),
    waiting: () => useHazards.getState().outbox.map((o) => o.hazard.id),
    refused: () => useHazards.getState().failed.map((f) => ({ id: f.hazard.id, reason: f.reason })),
    retry: () => useHazards.getState().retryFailed?.(),
    sent: () => server.sent('incident_hazards').map(idOf),
  },
  'catch points': {
    put: (...ids) => useCatchPoints.setState({ outbox: ids.map((id) => ({ point: { id, incident_id: 'inc', reported_by: ME, created_at: at } }) as never) }),
    flush: () => useCatchPoints.getState().flush(),
    waiting: () => useCatchPoints.getState().outbox.map((o) => o.point.id),
    refused: () => useCatchPoints.getState().failed.map((f) => ({ id: f.point.id, reason: f.reason })),
    retry: () => useCatchPoints.getState().retryFailed?.(),
    sent: () => server.sent('catch_points').map(idOf),
  },
  messages: {
    put: (...ids) =>
      useMessages.setState({ outbox: ids.map((id) => ({ message: { id: `local:${id}`, client_id: id, incident_id: 'inc', sender_id: ME, body: id, priority: 'normal' } }) as never) }),
    flush: () => useMessages.getState().flush(),
    waiting: () => useMessages.getState().outbox.map((o) => String(o.message.client_id)),
    refused: () => useMessages.getState().failed.map((f) => ({ id: String(f.message.client_id), reason: f.reason })),
    retry: () => useMessages.getState().retryFailed?.(),
    sent: () => server.sent('field_messages').map((b) => String((b as { client_id: string }).client_id)),
  },
  'task steps': {
    put: (...ids) => useAssignments.setState({ pending: ids.map((id) => ({ id, incident_id: 'inc', status: 'searching' }) as never) }),
    flush: () => useAssignments.getState().flush(),
    waiting: () => useAssignments.getState().pending.map((p) => p.id),
    refused: () => useAssignments.getState().failed.map((f) => ({ id: f.op.id, reason: f.reason })),
    retry: () => useAssignments.getState().retryFailed?.(),
    sent: () => server.asked.filter((a) => a.table === 'field_assignments' && a.method === 'PATCH').map((a) => /id=eq\.([^&]*)/.exec(a.query)![1]),
  },
  'search reports': {
    put: (...ids) =>
      useSearchReports.setState({
        pending: ids.map((id) => ({
          id, incidentId: 'inc', title: id, result: 'negative', percentCompleted: 50, at,
          effort: { incident_id: 'inc', client_id: id }, event: { incident_id: 'inc', client_id: id },
        })),
      }),
    flush: () => useSearchReports.getState().flush(),
    waiting: () => useSearchReports.getState().pending.map((r) => r.id),
    refused: () => useSearchReports.getState().failed.map((f) => ({ id: f.op.id, reason: f.reason })),
    retry: () => useSearchReports.getState().retryFailed(),
    sent: () => server.sent('search_efforts').map((b) => String((b as { client_id: string }).client_id)),
  },
  'segment marks': {
    put: (...ids) => useSearchAreas.setState({ pendingMarks: ids.map((id) => ({ areaId: id, incidentId: 'inc', patch: { status: 'x' }, ownerId: ME, attempts: 0 })) }),
    flush: () => useSearchAreas.getState().flushMarks(),
    waiting: () => useSearchAreas.getState().pendingMarks.map((m) => m.areaId),
    refused: () => (useSearchAreas.getState().failedMarks ?? []).map((f) => ({ id: f.mark.areaId, reason: f.reason })),
    retry: () => useSearchAreas.getState().retryFailed?.(),
    sent: () => server.asked.filter((a) => a.table === 'search_areas' && a.method === 'PATCH').map((a) => /id=eq\.([^&]*)/.exec(a.query)![1]),
  },
}
const each = Object.entries(kinds)

const denied: Reply = { status: 403, body: { code: '42501', message: 'new row violates row-level security policy for table "x"', details: null, hint: null } }
const missingIncident: Reply = {
  status: 409,
  body: { code: '23503', message: 'insert or update on table "x" violates foreign key constraint "x_incident_id_fkey"', details: 'Key (incident_id)=(i) is not present in table "incidents".', hint: null },
}
const writes = (a: Asked) => a.method !== 'GET'

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  const empty = { cache: [], pending: [], failed: [], syncing: false, ownerId: ME }
  useWaypoints.setState(empty)
  useSarRecords.setState(empty)
  useIncidents.setState({ ...empty, currentIncidentId: null })
  useVessels.setState(empty)
  useHazards.setState({ byIncident: {}, outbox: [], failed: [], syncing: false, ownerId: ME })
  useCatchPoints.setState({ byIncident: {}, outbox: [], failed: [], syncing: false, ownerId: ME })
  useMessages.setState({ byIncident: {}, outbox: [], receipts: [], failed: [], failedReceipts: [], seen: {}, syncing: false, ownerId: ME })
  useAssignments.setState({ byIncident: {}, pending: [], failed: [], syncing: false, ownerId: ME })
  useSearchAreas.setState({ byIncident: {}, pendingMarks: [], failedMarks: [], ownerId: ME })
  useSearchReports.setState({ pending: [], failed: [], received: [], syncing: false, ownerId: ME })
  useIncidentShare.setState({ queue: [], sending: false, refused: {}, sentUpTo: {}, lastError: null, unitIds: {}, unitOwner: ME, lastPublishedAt: 0 })
})

/** What each browser says when the connection drops, and what stands between it and the database. */
const NOT_ANSWERS: Record<string, () => Reply> = {
  'Chrome: Failed to fetch': () => new TypeError('Failed to fetch'),
  'iPhone: Load failed': () => new TypeError('Load failed'),
  'iPhone: The network connection was lost.': () => new TypeError('The network connection was lost.'),
  'Firefox: NetworkError': () => new TypeError('NetworkError when attempting to fetch resource.'),
  'Android: network changed': () => new TypeError('net::ERR_NETWORK_CHANGED'),
  'given up waiting': () => Object.assign(new Error('signal timed out'), { name: 'TimeoutError' }),
  'a gateway page (503)': () => ({ status: 503, body: '<html>upstream connect error</html>' }),
  'too many requests (429)': () => ({ status: 429, body: { message: 'Too many requests' } }),
  'the usage limit of the service (402)': () => ({ status: 402, body: { message: 'exceed_egress_quota' } }),
  'something in between says no (403)': () => ({ status: 403, body: '<html>Forbidden by the network</html>' }),
  'the database is out of space': () => ({ status: 503, body: { code: '53100', message: 'could not extend file', details: null, hint: null } }),
  'the database takes no writes for now': () => ({ status: 405, body: { code: '25006', message: 'cannot execute INSERT in a read-only transaction', details: null, hint: null } }),
  'the database lost its connection': () => ({ status: 503, body: { code: '08006', message: 'connection failure', details: null, hint: null } }),
  'the sign-in ran out (401)': () => ({ status: 401, body: { code: 'PGRST301', message: 'JWT expired', details: null, hint: null } }),
}

describe('no answer is not a refusal', () => {
  for (const [name, reply] of Object.entries(NOT_ANSWERS)) {
    it.each(each)(`${name}: %s stay queued`, async (_kind, q) => {
      q.put('a', 'b')
      server.answer = (a) => (writes(a) ? reply() : undefined)
      for (let i = 0; i < 5; i++) await q.flush()
      expect(q.refused()).toEqual([])
      expect(q.waiting()).toEqual(['a', 'b'])
      server.answer = () => undefined
      await q.flush()
      expect(q.waiting()).toEqual([])
    })
  }
})

/** Every kind of work, as the screens call it. */
const CALLED: Record<string, string> = { 'clues and records': 'clues & records', 'task steps': 'assignment updates' }

describe('what every screen says about it', () => {
  it.each(each)('%s: counted while they wait, named with the reason once refused, sent or deleted from there', async (kind, q) => {
    const called = CALLED[kind] ?? kind
    q.put('a')
    expect(unsent()).toEqual({ waiting: { [called]: 1 }, refused: [] })
    server.answer = (a) => (writes(a) ? denied : undefined)
    for (let i = 0; i < 3; i++) await q.flush()
    const item = { what: expect.any(String), reason: 'You are not allowed to save this there.' }
    expect(unsent()).toEqual({ waiting: {}, refused: [{ kind: called, items: [item] }] })
    server.answer = () => undefined
    await retryRefused(called)
    expect(unsent()).toEqual({ waiting: {}, refused: [] })
    expect(q.sent().filter((id) => id === 'a').length).toBeGreaterThan(3)

    q.put('b')
    server.answer = (a) => (writes(a) ? denied : undefined)
    for (let i = 0; i < 3; i++) await q.flush()
    discardRefused(called)
    expect(unsent()).toEqual({ waiting: {}, refused: [] })
  })
})

it('a photo that takes minutes does not hold up what is recorded meanwhile', async () => {
  let gone = () => {}
  const real = useWaypoints.getState().drainStagedPhotos
  useWaypoints.setState({ drainStagedPhotos: () => new Promise((r) => (gone = () => r(1))) })
  try {
    void flushAll()
    await new Promise((r) => setTimeout(r, 20))
    kinds['clues and records'].put('clue')
    void flushAll()
    await vi.waitFor(() => expect(kinds['clues and records'].waiting()).toEqual([]))
  } finally {
    useWaypoints.setState({ drainStagedPhotos: real })
    gone()
  }
})

describe('on a phone that has been handed over', () => {
  it.each(each.filter(([kind]) => kind !== 'segment marks' && kind !== 'search reports'))('%s: the last person\'s are not sent as this one\'s', async (_kind, q) => {
    q.put('a')
    const stores = [useWaypoints, useSarRecords, useIncidents, useVessels, useHazards, useCatchPoints, useMessages, useAssignments, useSearchReports]
    for (const s of stores as unknown as { setState: (n: object) => void }[]) s.setState({ ownerId: 'somebody else' })
    await q.flush()
    expect(server.asked.filter(writes)).toEqual([])
    expect(q.waiting()).toEqual(['a'])
  })

  it('search reports: put away under their owner at the first pass', async () => {
    kinds['search reports'].put('a')
    useSearchReports.setState({ ownerId: 'somebody else' })
    await useSearchReports.getState().flush()
    expect(server.asked.filter(writes)).toEqual([])
    expect(useSearchReports.getState()).toMatchObject({ ownerId: ME, pending: [] })
    expect(takeUnsent('searchreports', 'somebody else')).toMatchObject({ pending: [{ id: 'a' }] })
  })

  it('segment marks: each carries who made it', async () => {
    useSearchAreas.setState({ pendingMarks: [{ areaId: 'a', incidentId: 'inc', patch: { status: 'x' }, ownerId: 'somebody else', attempts: 0 }] })
    await useSearchAreas.getState().flushMarks()
    expect(server.asked.filter(writes)).toEqual([])
    expect(useSearchAreas.getState().pendingMarks).toHaveLength(1)
  })
})

describe('a refusal', () => {
  it.each(each)('%s: is kept with the reason, does not hold up the rest, and can be sent again', async (_kind, q) => {
    q.put('a', 'b')
    server.answer = (a) => (writes(a) && JSON.stringify([a.body, a.query]).includes('a"') || /eq\.a(&|$)/.test(a.query) ? denied : undefined)
    for (let i = 0; i < 4; i++) await q.flush()
    expect(q.waiting()).toEqual([])
    expect(q.refused()).toEqual([{ id: 'a', reason: 'You are not allowed to save this there.' }])
    expect(q.sent()).toContain('b')

    server.reset()
    await q.retry()
    expect(q.refused()).toEqual([])
    expect(q.waiting()).toEqual([])
    expect(q.sent()).toEqual(['a'])
  })

  it.each([
    ['task steps', kinds['task steps']],
    ['segment marks', kinds['segment marks']],
  ])('%s: "nothing changed" is not believed from a phone whose sign-in ran out during the pass', async (_kind, q) => {
    q.put('a')
    const signedIn = vi.spyOn(supabase.auth, 'getSession')
    server.answer = (a) => {
      if (a.method !== 'PATCH') return undefined
      // The database answers a stranger like this: accepted, no rows.
      signedIn.mockResolvedValue({ data: { session: null }, error: null } as never)
      return { status: 200, body: [] }
    }
    await q.flush()
    signedIn.mockRestore()
    expect(q.waiting()).toEqual(['a'])
    expect(q.refused()).toEqual([])
    server.answer = () => undefined
    await q.flush()
    expect(q.waiting()).toEqual([])
    expect(q.refused()).toEqual([])
  })

  it('"nothing changed" once, because the sign-in was just being renewed, is asked again', async () => {
    const q = kinds['task steps']
    q.put('a')
    let asked = 0
    server.answer = (a) => (a.method === 'PATCH' && asked++ === 0 ? { status: 200, body: [] } : undefined)
    await q.flush()
    expect(q.waiting()).toEqual([])
    expect(q.refused()).toEqual([])
  })

  it('is told in plain words, never in the database\'s own', async () => {
    const q = kinds.boats
    q.put('a')
    server.answer = (a) => (writes(a) ? { status: 400, body: { code: '23514', message: 'new row for relation "vessels" violates check constraint "vessels_draft_m_check"', details: null, hint: null } } : undefined)
    for (let i = 0; i < 3; i++) await q.flush()
    expect(q.refused()[0].reason).toBe('The server does not take one of the values in it. Enter it again with other values.')
  })

  it('what waits is counted in words', () => {
    expect(inWords({ SOS: 1, people: 1, 'clues & records': 1, photos: 1, boats: 2 })).toBe('1 SOS, 1 person, 1 clue or record, 1 photo, 2 boats')
  })

  it('a read receipt command refused is kept too', async () => {
    useMessages.setState({ receipts: [{ id: 'm1', field: 'read_at', at }] as never })
    server.answer = (a) => (writes(a) ? denied : undefined)
    for (let i = 0; i < 4; i++) await useMessages.getState().flush()
    expect(useMessages.getState().receipts).toEqual([])
    expect(useMessages.getState().failedReceipts).toMatchObject([{ receipt: { id: 'm1' } }])
  })

  it('work an older version set aside for a lost signal goes out by itself', async () => {
    for (const [, q] of each) q.put('old')
    server.answer = (a) => (writes(a) ? denied : undefined)
    for (let i = 0; i < 3; i++) for (const [, q] of each) await q.flush()
    // As those versions stored it.
    const asStored = <T extends { reason: string }>(l: T[]) => l.map((f) => ({ ...f, reason: 'TypeError: Load failed' }))
    for (const s of [useWaypoints, useSarRecords, useIncidents, useVessels, useHazards, useCatchPoints, useMessages, useAssignments, useSearchReports] as unknown as {
      getState: () => { failed: { reason: string }[] }
      setState: (n: object) => void
    }[]) {
      s.setState({ failed: asStored(s.getState().failed) })
    }
    useSearchAreas.setState({ failedMarks: asStored(useSearchAreas.getState().failedMarks) })
    server.reset()
    vi.stubGlobal('window', { setInterval: () => 0, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {} })
    vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} })
    startSyncLoop()()
    await flushAll()
    await flushAll()
    for (const [kind, q] of each) expect([kind, q.sent()]).toEqual([kind, ['old']])
  })
})

describe('recorded or put back while a slow write is on its way', () => {
  it.each(each)('%s: nothing is lost', async (_kind, q) => {
    q.put('bad')
    server.answer = (a) => (writes(a) ? denied : undefined)
    for (let i = 0; i < 3; i++) await q.flush()
    expect(q.refused()).toHaveLength(1)

    server.reset()
    q.put('first', 'second')
    let go = () => {}
    const slow = new Promise<void>((r) => (go = r))
    let held = false
    server.answer = async (a) => {
      if (!writes(a) || held) return undefined
      held = true
      await slow
      return undefined
    }
    const sending = q.flush()
    await vi.waitFor(() => expect(held).toBe(true))
    // "Retry" pressed now.
    const retried = q.retry()
    go()
    await Promise.all([sending, retried])
    await q.flush()
    expect(q.waiting()).toEqual([])
    expect(q.refused()).toEqual([])
    expect([...new Set(q.sent())].sort()).toEqual(['bad', 'first', 'second'])
  })
})

describe('a search opened out of signal', () => {
  it('what belongs to it waits for it, also when it was refused', async () => {
    server.answer = (a) => (a.table === 'incidents' && writes(a) ? new TypeError('Load failed') : writes(a) ? missingIncident : undefined)
    useIncidents.setState({ pending: [{ kind: 'create', incident: incident('inc') }] })
    const { hazards, messages, 'catch points': catches } = kinds
    hazards.put('h')
    messages.put('m')
    catches.put('c')
    useWaypoints.setState({ pending: [{ kind: 'create', waypoint: waypoint('w', { incident_id: 'inc' }) }] })
    useSarRecords.setState({ pending: [{ kind: 'create', record: record('r', { incident_id: 'inc' }) }] })
    for (let i = 0; i < 4; i++) await flushAll()
    expect([useWaypoints.getState().failed, useSarRecords.getState().failed, hazards.refused(), messages.refused(), catches.refused()]).toEqual([[], [], [], [], []])

    server.answer = (a) => (a.table === 'incidents' && writes(a) ? denied : undefined)
    for (let i = 0; i < 4; i++) await flushAll()
    expect(useIncidents.getState().failed).toHaveLength(1)
    expect(server.sent('waypoints')).toEqual([])
    expect(kinds.waypoints.waiting()).toEqual(['w'])

    server.answer = () => undefined
    await useIncidents.getState().retryFailed()
    await flushAll()
    for (const table of ['incidents', 'waypoints', 'sar_records', 'incident_hazards', 'field_messages', 'catch_points']) {
      expect([table, server.sent(table).length > 0]).toEqual([table, true])
    }
  })

  it('a waypoint and a record of a search command removed are kept, without it', async () => {
    useWaypoints.setState({ pending: [{ kind: 'create', waypoint: waypoint('w', { incident_id: 'gone' }) }] })
    useSarRecords.setState({ pending: [{ kind: 'create', record: record('r', { incident_id: 'gone' }) }] })
    server.answer = (a) => (writes(a) && (a.body as { incident_id?: string }).incident_id === 'gone' ? missingIncident : undefined)
    await flushAll()
    expect(kinds.waypoints.waiting()).toEqual([])
    expect(server.sent('waypoints').at(-1)).toMatchObject({ id: 'w', incident_id: null })
    expect(server.sent('sar_records').at(-1)).toMatchObject({ id: 'r', incident_id: null })
  })
})
