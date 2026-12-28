import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Fix, Incident } from '@/lib/types'

/**
 * SOS from the field. The stand-in answers the way the shared database does:
 * unique client_id, a refused insert is an error, an incident that is not
 * there breaks the foreign key, and people read what they may read.
 */
type Row = Record<string, unknown>
const db: Record<string, Row[]> = { field_events: [], field_messages: [], incident_shared_state: [] }
let signal: 'good' | 'none' | 'hangs' = 'good'
let answerLost = 0
const incidentsOnServer = new Set<string>()
let refuseMessages = false
let session = 'me'

vi.mock('@/lib/supabase', () => {
  const read = (table: string) => {
    const where: [string, unknown][] = []
    const q = {
      select: () => q,
      eq: (c: string, v: unknown) => (where.push([c, v]), q),
      in: () => q,
      order: () => q,
      limit: async () => ({ data: db[table].filter((r) => where.every(([c, v]) => r[c] === v)), error: null }),
      maybeSingle: async () => ({ data: db[table].find((r) => where.every(([c, v]) => r[c] === v)) ?? null, error: null }),
    }
    return q
  }
  return {
    errorMessage: (e: unknown) => String((e as { message?: string })?.message ?? e),
    supabase: {
      auth: { getSession: async () => ({ data: { session: { user: { id: session } } } }) },
      from: (table: string) => ({
        ...read(table),
        upsert: (row: Row) => ({
          abortSignal: async (s: AbortSignal) => {
            if (signal === 'hangs') {
              await new Promise((r) => s.addEventListener('abort', r))
              return { error: { name: 'AbortError', message: 'aborted' } }
            }
            if (signal === 'none') {
              const e = new TypeError('Failed to fetch')
              return { error: e }
            }
            if (row.incident_id && !incidentsOnServer.has(row.incident_id as string)) {
              return { error: { code: '23503', message: 'violates foreign key constraint' } }
            }
            if (table === 'field_messages' && refuseMessages) {
              return { error: { code: '42501', message: 'new row violates row-level security policy' } }
            }
            if (!db[table].some((r) => r.client_id === row.client_id)) db[table].push({ ...row })
            if (answerLost > 0) {
              answerLost -= 1
              return { error: new TypeError('Failed to fetch') }
            }
            return { error: null }
          },
        }),
      }),
    },
  }
})

import { useSos, currentSos } from './useSos'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useIncidentShare } from './useIncidentShare'
import { useTeams } from './useTeams'
import { useTracker } from './useTracker'
import type { FieldMessage } from '@/lib/command'
import { crewSos, openAlarms, sosStatus, type SosEvent } from '@/lib/sos'

const incident = { id: 'inc', client_id: 'inc', incident_number: 'INC-7', status: 'active', team_id: 't', current_ic_id: 'ic', created_by: 'ic' } as Incident
const fix = (over: Partial<Fix> = {}): Fix => ({
  lat: 29.305, lon: -94.811667, accuracy: 8, speed: null, heading: null, altitude: null,
  timestamp: Date.now(), receivedAt: Date.now(), ...over,
})
const mine = () => useSos.getState().entries[0]
const status = () => sosStatus(mine(), useSos.getState().outbox)
const setFix = (f: Fix | null, once: () => Promise<Fix | null> = async () => f) =>
  useTracker.setState({ fix: f, once } as never)

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T14:02:00Z') })
  vi.stubGlobal('navigator', { onLine: true })
  for (const t of Object.keys(db)) db[t] = []
  signal = 'good'
  answerLost = 0
  refuseMessages = false
  session = 'me'
  incidentsOnServer.clear()
  incidentsOnServer.add('inc')
  useAuth.setState({ user: { id: 'me' } } as never)
  useTeams.setState({ activeTeamId: 't' } as never)
  useIncidents.setState({ cache: [incident], pending: [], failed: [], currentIncidentId: 'inc', ownerId: 'me' })
  useIncidentShare.setState({ unitIds: { inc: 'unit-1' } } as never)
  useSos.setState({ entries: [], outbox: [], others: {}, seen: {} })
  setFix(fix())
})
afterEach(async () => {
  useSos.setState({ entries: [], outbox: [] })
  await vi.advanceTimersByTimeAsync(20_000)
  vi.useRealTimers()
})

describe('sending an SOS', () => {
  it('writes the row command listens for, and an emergency message to whoever runs the search', async () => {
    await useSos.getState().raise()
    expect(db.field_events).toHaveLength(1)
    expect(db.field_events[0]).toMatchObject({
      event_type: 'sos', severity: 'critical', user_id: 'me', asset_id: 'unit-1', incident_id: 'inc',
      lat: 29.305, lng: -94.811667, recorded_at: '2026-12-28T14:02:00.000Z',
      extras: { accuracy_m: 8, position_at: '2026-12-28T14:02:00.000Z' },
    })
    expect(db.field_events[0].client_id).toBe(db.field_events[0].id)
    expect(db.field_messages).toHaveLength(1)
    expect(db.field_messages[0]).toMatchObject({
      client_id: `sos:${mine().id}`, sender_id: 'me', recipient_id: 'ic', recipient_asset_id: null, priority: 'emergency',
    })
    expect(status().title).toMatch(/^Sent, command has it/)
  })

  it('never says sent with no signal, keeps trying, and sends one alarm when it comes back', async () => {
    signal = 'none'
    await useSos.getState().raise()
    expect(status().title).toBe('Not sent yet: call on channel 16 or 911')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(status().title).toBe('Not sent yet: call on channel 16 or 911')
    signal = 'good'
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.field_events).toHaveLength(1)
    expect(status().title).toMatch(/^Sent, command has it/)
  })

  it('signed out by the server: says that it cannot go, and what to press', async () => {
    signal = 'none'
    await useSos.getState().raise()
    const told = sosStatus(mine(), useSos.getState().outbox, true)
    expect(told).toMatchObject({ tone: 'alert', title: 'Not sent yet: call on channel 16 or 911' })
    expect(told.detail).toMatch(/signed out.*sign in/i)
    expect(told.detail).not.toMatch(/keeps trying/)
  })

  it('a try that hangs is given up after 10 s and tried again', async () => {
    signal = 'hangs'
    const raised = useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(11_000)
    signal = 'good'
    await vi.advanceTimersByTimeAsync(11_000)
    await raised
    expect(db.field_events).toHaveLength(1)
    expect(mine().sentAt).not.toBeNull()
  })

  it('a lost answer never makes a second alarm', async () => {
    answerLost = 2
    await useSos.getState().raise()
    expect(mine().sentAt).toBeNull()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mine().sentAt).not.toBeNull()
    expect(db.field_events).toHaveLength(1)
    expect(db.field_messages).toHaveLength(1)
  })

  it('does not wait for a search that is not on the server yet', async () => {
    incidentsOnServer.clear()
    await useSos.getState().raise()
    expect(db.field_events[0]).toMatchObject({ incident_id: null, extras: { incident_id: 'inc' } })
    expect(status().title).toMatch(/nobody sees it/)
    expect(status().detail).toMatch(/channel 16 or 911/)
  })

  it('goes out when the message with it is refused, and says so honestly', async () => {
    refuseMessages = true
    await useSos.getState().raise()
    expect(mine().sentAt).not.toBeNull()
    // The report is in, but the person in charge may not be able to read it.
    expect(status()).toMatchObject({ tone: 'alert', title: expect.stringMatching(/nobody sees it/) })
    expect(status().detail).toMatch(/has not got through yet.*channel 16 or 911/)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(useSos.getState().outbox).toEqual([])
    expect(db.field_messages).toEqual([])
    expect(status().detail).toMatch(/was refused.*channel 16 or 911/)
  })

  it('the message gets through when it takes minutes to be put on the search', async () => {
    refuseMessages = true
    await useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    refuseMessages = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.field_messages).toHaveLength(1)
    expect(status().title).toMatch(/^Sent, command has it/)
  })

  it('still goes to whoever ran the search when that has just been closed, and says that it is over', async () => {
    useIncidents.setState({ cache: [{ ...incident, status: 'closed', ended_at: '2026-12-28T13:00:00Z' } as Incident] })
    await useSos.getState().raise()
    expect(db.field_events[0]).toMatchObject({ incident_id: 'inc' })
    expect(db.field_messages[0]).toMatchObject({ recipient_id: 'ic', priority: 'emergency' })
    expect(status()).toMatchObject({ tone: 'alert', detail: 'This search is over. Call on channel 16 or 911.' })
    // Not yesterday's.
    useIncidents.setState({ cache: [{ ...incident, status: 'closed', ended_at: '2026-12-26T13:00:00Z' } as Incident] })
    await useSos.getState().raise()
    expect(db.field_events[1]).toMatchObject({ incident_id: null })
  })

  it('a second one is a second alarm, also straight after a false alarm', async () => {
    await useSos.getState().raise()
    const first = mine().id
    await useSos.getState().cancel(first)
    await useSos.getState().raise()
    expect(mine().id).not.toBe(first)
    expect(db.field_events.map((r) => r.event_type)).toEqual(['sos', 'status_update', 'sos'])
    expect(status().title).toMatch(/^Sent, command has it/)
  })

  it('with no search open it is sent, and the crew is told nobody may see it', async () => {
    useIncidents.setState({ cache: [], currentIncidentId: null })
    await useSos.getState().raise()
    expect(db.field_events[0]).toMatchObject({ incident_id: null, event_type: 'sos' })
    expect(db.field_messages).toEqual([])
    expect(status()).toMatchObject({ tone: 'alert' })
  })

  it('is not sent under another account', async () => {
    signal = 'none'
    await useSos.getState().raise()
    session = 'somebody-else'
    signal = 'good'
    await vi.advanceTimersByTimeAsync(20_000)
    expect(db.field_events).toEqual([])
    expect(currentSos(useSos.getState().entries, 'somebody-else')).toBeNull()
  })
})

describe('the position', () => {
  it('waits up to 8 s for a fix, and the SOS is on the phone meanwhile', async () => {
    setFix(null, () => new Promise((r) => setTimeout(() => r(fix({ lat: 29.4 })), 3000)))
    const raised = useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(100)
    expect(useSos.getState().outbox[0].what).toBe('sos')
    expect(db.field_events).toEqual([])
    await vi.advanceTimersByTimeAsync(3000)
    await raised
    expect(db.field_events[0].lat).toBe(29.4)
  })

  it('goes without one after 8 s and says so, then sends the position when there is one', async () => {
    setFix(null, () => new Promise(() => {}))
    const raised = useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(8_100)
    await raised
    expect(db.field_events[0]).toMatchObject({ lat: null, lng: null })
    expect(db.field_events[0].description).toMatch(/No position/)
    setFix(fix())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.field_events).toHaveLength(2)
    expect(db.field_events[1]).toMatchObject({ event_type: 'sos', lat: 29.305, extras: { follows_sos: mine().id } })
    // Once, not every five seconds.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(db.field_events).toHaveLength(2)
  })

  it('an old position is sent as old, never as now', async () => {
    const six = Date.now() - 6 * 60_000
    setFix(fix({ timestamp: six, receivedAt: six }), () => new Promise(() => {}))
    const raised = useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(8_100)
    await raised
    expect((db.field_events[0].extras as Row).position_at).toBe('2026-12-28T13:56:00.000Z')
    expect(db.field_events[0].description).toMatch(/The position is an old one, from /)
    expect(db.field_messages[0].body).toMatch(/within 8 m, from /)
  })
})

describe('after it is sent', () => {
  it('says a person has seen it only when one has', async () => {
    await useSos.getState().raise()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mine().confirmed).toBeNull()
    db.incident_shared_state.push({
      incident_id: 'inc', key: `sos_ack:${mine().id}`, value: { by: 'ic', by_name: 'Kim', at: '2026-12-28T14:03:00Z' },
    })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mine().confirmed).toEqual({ by: 'Kim', at: '2026-12-28T14:03:00Z' })
    expect(status().title).toBe('Command has confirmed your SOS')
  })

  it('counts the person in charge reading the message as seen', async () => {
    await useSos.getState().raise()
    db.field_messages[0].read_at = '2026-12-28T14:04:00Z'
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mine().confirmed).toEqual({ by: null, at: '2026-12-28T14:04:00Z' })
    expect(status().title).toBe('Command has seen your SOS')
  })

  it('a false alarm is a second report; the first stays', async () => {
    await useSos.getState().raise()
    await useSos.getState().cancel(mine().id)
    expect(db.field_events).toHaveLength(2)
    expect(db.field_events[1]).toMatchObject({ event_type: 'status_update', severity: 'warning', extras: { cancels_sos: mine().id } })
    expect(db.field_messages[1]).toMatchObject({ priority: 'urgent', recipient_id: 'ic' })
    expect(status().title).toBe('SOS cancelled')
  })

  it('a false alarm that may have got through is taken back; one that never left is just dropped', async () => {
    signal = 'none'
    await useSos.getState().raise()
    await useSos.getState().cancel(mine().id)
    expect(status().title).toBe('False alarm not sent yet')
    signal = 'good'
    await vi.advanceTimersByTimeAsync(5_000)
    expect(db.field_events.map((r) => r.event_type)).toEqual(['status_update'])

    useSos.setState({ entries: [], outbox: [] })
    vi.stubGlobal('navigator', { onLine: false })
    await useSos.getState().raise()
    await useSos.getState().cancel(mine().id)
    expect(useSos.getState().entries).toEqual([])
    expect(useSos.getState().outbox).toEqual([])
  })
})

describe('other crews\' SOS', () => {
  const now = Date.parse('2026-12-28T14:02:00Z')
  const event = (over: Partial<SosEvent>): SosEvent => ({
    id: 'e1', client_id: 'c1', user_id: 'them', asset_id: null, incident_id: 'inc', event_type: 'sos',
    description: 'SOS', lat: '29.3', lng: '-94.8', extras: {}, recorded_at: '2026-12-28T14:00:00Z', ...over,
  })
  const message = (over: Partial<FieldMessage> = {}): FieldMessage => ({
    id: 'm1', client_id: 'sos:c1', incident_id: 'inc', sender_id: 'them', recipient_id: 'me', recipient_asset_id: null,
    body: 'SOS: this crew needs help now.', priority: 'emergency', thread_id: null, in_reply_to: null,
    delivered_at: null, read_at: null, created_at: '2026-12-28T14:00:00Z', ...over,
  })
  const alarms = (events: SosEvent[], messages: FieldMessage[] = [], seen: Record<string, string> = {}, userId = 'me') => {
    const a = openAlarms({ events, messages, seen, userId, unitId: null, nowMs: now })
    return { sos: a.sos.map((s) => s.key), orders: a.orders.map((m) => m.id), answered: a.answered.map((m) => m.id) }
  }

  it('each stands on its own until it is put away, and mine is not an alarm to me', () => {
    const events = [event({}), event({ id: 'e2', client_id: 'c2', user_id: 'other' }), event({ id: 'e3', client_id: 'c3', user_id: 'me' })]
    expect(alarms(events).sos).toEqual(['c1', 'c2'])
    useSos.getState().markSeen('me', 'c1')
    expect(alarms(events, [], useSos.getState().seen).sos).toEqual(['c2'])
    // The next person on this phone has not seen it.
    expect(alarms(events, [], useSos.getState().seen, 'mate').sos).toEqual(['c1', 'c2', 'c3'])
  })

  it('a position that follows belongs to the first alarm, and a cancelled one is over', () => {
    const first = event({ lat: null, lng: null })
    const follow = event({ id: 'e2', client_id: 'c2', extras: { follows_sos: 'c1', accuracy_m: 12 }, recorded_at: '2026-12-28T14:01:00Z' })
    const open = crewSos([follow, first], [], 'me', now)
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ key: 'c1', position: { lat: 29.3, lon: -94.8, accuracyM: 12 } })
    expect(alarms([follow, first], [], { 'me:c1': 'x' }).sos).toEqual([])
    const cancel = event({ id: 'e4', client_id: 'c4', event_type: 'status_update', extras: { cancels_sos: 'c1' } })
    expect(alarms([follow, first, cancel]).sos).toEqual([])
  })

  it('the report and the message are one alarm, answered once, in either order', () => {
    const none = { sos: [], orders: [], answered: [] }
    expect(alarms([event({})], [message()])).toEqual({ ...none, sos: ['c1'] })
    // Before the report can be read, the message is the alarm.
    expect(alarms([], [message()])).toEqual({ ...none, orders: ['m1'] })
    // Report answered, message in later: no second alarm, and it counts as read.
    expect(alarms([event({})], [message()], { 'me:c1': 'x' })).toEqual({ ...none, answered: ['m1'] })
    // Message read, report in later.
    expect(alarms([event({})], [message({ read_at: '2026-12-28T14:01:00Z' })])).toEqual(none)
  })

  it('a false alarm silences both, by report or by message, but only from the crew that sent it', () => {
    const none = { sos: [], orders: [], answered: [] }
    const report = event({ id: 'e4', client_id: 'c4', event_type: 'status_update', extras: { cancels_sos: 'c1' } })
    const word = message({ id: 'm2', client_id: 'sos-cancel:c1', priority: 'urgent' })
    expect(alarms([event({}), report], [message()])).toEqual(none)
    expect(alarms([event({})], [message(), word])).toEqual(none)
    expect(alarms([], [message(), word])).toEqual(none)
    expect(alarms([event({}), { ...report, user_id: 'other' }], [message(), { ...word, sender_id: 'other' }]).sos).toEqual(['c1'])
  })

  it('an emergency from days ago does not cover the screen of a crew that has just joined', () => {
    const old = message({ id: 'm3', client_id: 'x', created_at: '2026-12-26T14:00:00Z' })
    expect(alarms([], [old, message({ id: 'm4', client_id: 'y', created_at: '2026-12-28T02:00:00Z' })]).orders).toEqual(['m4'])
  })
})
