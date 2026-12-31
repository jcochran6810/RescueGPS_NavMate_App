/**
 * Two crews take the same call. What a phone hears of the other search, what
 * it may not hear, and what its two answers do. The server here hands out what
 * the request asks for and nothing else.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import { draftAsCompared, asCompared } from '@/lib/wizard/similar'
import { similarSearch } from '@/lib/wizard/similarSearch.js'
import { emptyStart, pickKind, setPlace, setWhen } from '@/lib/wizard/start'
import type { Incident } from '@/lib/types'
import { startSearch } from './startSearch'
import { useAlerts } from './useAlerts'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useSection } from './useSection'
import { answeredFor, openSimilar, readsAgain, tellOfSimilar, useSimilar } from './useSimilar'
import { draftOfStart, useStartDraft } from './useStartDraft'
import { useTeams } from './useTeams'

const MATE = '44444444-4444-4444-8444-444444444444'
const TEAM = '22222222-2222-4222-8222-222222222222'
const MINE = 'a0000000-0000-4000-8000-000000000001'
const id = (n: number) => `c0000000-0000-4000-8000-00000000000${n}`
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
type Row = Record<string, unknown>
let rows: Row[] = []

const row = (n: number, over: Row = {}): Row => ({
  id: id(n), client_id: id(n), team_id: TEAM, incident_number: `INC-${n}`, incident_type: 'missing_person_piw', incident_name: '', urgency_level: null, status: 'active',
  lkp_lat: 29.37, lkp_lng: -94.75, lkp_time: ago(4), lkp_source: null, incident_time: null, time_last_alive: null, summary: '', details: {},
  created_by: MATE, current_ic_id: MATE, created_at: ago(4), updated_at: ago(4), ...over,
})

function database(a: Asked): Reply | undefined {
  if (a.table === 'team_members') return { status: 200, body: [{ team_id: TEAM }] }
  if (a.table !== 'incidents') return undefined
  if (a.method === 'POST') {
    rows.push({ created_at: ago(0), updated_at: ago(0), created_by: ME, ...(a.body as Row) })
    return { status: 201 }
  }
  if (a.method !== 'GET') return undefined
  const q = new URLSearchParams(a.query)
  const byId = q.get('id')?.slice(3)
  if (byId) return { status: 200, body: rows.find((r) => r.id === byId) ?? null }
  const or = q.get('or') ?? ''
  const teams = /team_id\.in\.\(([^)]*)\)/.exec(or)?.[1].split(',') ?? []
  const who = /created_by\.eq\.([^,)]*)/.exec(or)?.[1]
  const listed = (r: Row) => {
    const own = Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'details'))
    for (const [, key] of (q.get('select') ?? '').matchAll(/details->(\w+)/g)) own[key] = (r.details as Row | undefined)?.[key] ?? null
    return own
  }
  return { status: 200, body: rows.filter((r) => (!or || r.created_by === who || teams.includes(String(r.team_id))) && r.client_id !== null).map(listed) }
}

const draft = () => setWhen(setPlace(pickKind(emptyStart(MINE, 'b0000000-0000-4000-8000-000000000001'), 'missing_person_piw'), { lat: 29.35, lon: -94.75 }, { way: 'gps', accuracyM: 8 }), 'minus_10', Date.now())
const here = () => useIncidents.getState().visible()
const found = () => similarSearch(draftAsCompared(draft()), here().map(asCompared), Date.now(), answeredFor(useSimilar.getState(), MINE))
const incident = (which: string) => here().find((i) => i.id === which) as Incident
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5)) }

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  server.answer = database
  rows = []
  localStorage.clear()
  useAuth.setState({ user: { id: ME }, profile: { call_sign: 'Unit 1' } } as never)
  useTeams.setState({ activeTeamId: null, teams: [] } as never)
  useIncidents.setState({ cache: [], pending: [], failed: [], currentIncidentId: null, lastSearchId: null, ownerId: ME, syncing: false, loading: false })
  useSimilar.setState({ notTheSame: {}, told: {} })
  useAlerts.setState({ list: [], known: {}, muted: true, ownerId: ME })
  useStartDraft.setState({ drafts: { [ME]: draft() }, showing: true })
  useSection.setState({ tab: 'home' })
})

describe('what a phone compares with', () => {
  it("hears of a teammate's search while the start screen is open, by the list it always reads", async () => {
    await useIncidents.getState().load()
    expect(found()).toBeNull()
    const usual = server.asked.filter((a) => a.table === 'incidents').map((a) => a.query)
    rows.push(row(1))
    expect(readsAgain(true, null, 7, Date.now())).toBe(true)
    await useIncidents.getState().load()
    expect(found()).toMatchObject({ id: id(1), distanceNm: 1.2, openedMinutesAgo: 4 })
    const again = server.asked.filter((a) => a.table === 'incidents').map((a) => a.query).slice(usual.length)
    expect(again).toEqual(usual)
  })

  it('not with a search of strangers, nor with one of command this crew has not joined', async () => {
    rows.push(row(1, { team_id: null }), row(2, { team_id: null, client_id: 'a-save-key' }))
    await useIncidents.getState().load()
    expect(found()).toBeNull()
  })

  it('a circle given for a search this phone never opened counts, and no other answer about it is read', async () => {
    const circle = { positionKnown: false, positionRadiusNm: 10, areaBounds: { north: 29.7334, south: 29.4, east: -94.5585, west: -94.9415 } }
    const said = { eyewitnessContact: 'not for this phone', activityDescription: 'not in the list' }
    // Middle 13 nm away: only the 10 nm around it makes it one place.
    rows.push(row(1, { lkp_lat: 29.5667, details: { ...circle, ...said } }))
    await useIncidents.getState().load()
    expect(found()).toMatchObject({ id: id(1), distanceNm: 13 })
    expect(incident(id(1)).more).toBeUndefined()
    expect(localStorage.getItem('navmate.incidents.v1')).toContain('positionRadiusNm')
    expect(localStorage.getItem('navmate.incidents.v1')).not.toMatch(/not for this phone|not in the list/)
    // The same middle without a circle, and one that was said about another position.
    rows = [row(1, { lkp_lat: 29.5667 })]
    await useIncidents.getState().load()
    expect(found()).toBeNull()
    rows = [row(1, { lkp_lat: 29.5667, details: { ...circle, areaBounds: { north: 28.7, south: 28.3, east: -94.5, west: -94.9 } } })]
    await useIncidents.getState().load()
    expect(found()).toBeNull()
  })

  it('without signal it compares with what is on the phone, and asks nobody', async () => {
    rows.push(row(1))
    await useIncidents.getState().load()
    vi.stubGlobal('navigator', { onLine: false })
    server.asked.length = 0
    rows.push(row(2, { lkp_lat: 29.35 }))
    await useIncidents.getState().load()
    expect(found()?.id).toBe(id(1))
    expect(server.asked).toEqual([])
  })

  it('the list is read each time at the start and for 5 minutes after it, then once a minute, and not on a search this phone only follows', () => {
    const turns = [0, 1, 2, 3, 4, 5, 6]
    const on = (at: string | null) => turns.filter((t) => readsAgain(false, at, t, Date.now()))
    expect(on(ago(4))).toEqual(turns)
    expect(on(ago(6))).toEqual([0, 3, 6])
    expect(on(null)).toEqual([])
  })
})

describe('"Open that one"', () => {
  it('goes to the other search and keeps every answer', async () => {
    rows.push(row(1))
    await useIncidents.getState().load()
    const before = draftOfStart(useStartDraft.getState(), ME)
    openSimilar(id(1))
    expect(useIncidents.getState().activeIncident(null)?.id).toBe(id(1))
    expect(useSection.getState().tab).toBe('incident')
    expect(useStartDraft.getState().showing).toBe(false)
    expect(draftOfStart(useStartDraft.getState(), ME)).toEqual(before)
    expect(rows).toHaveLength(1)
    // On the phone too: it may be switched off now.
    expect(localStorage.getItem('navmate.startsearch.v1')).toContain('missing_person_piw')
  })

  it('opens a search of command here when the crew has joined it', async () => {
    rows.push(row(3, { team_id: null, client_id: null }))
    useIncidents.setState({ currentIncidentId: id(3) })
    await useIncidents.getState().load()
    expect(found()?.id).toBe(id(3))
    openSimilar(id(3))
    expect(useIncidents.getState().activeIncident(null)?.id).toBe(id(3))
  })

  it('after Start it leaves the first one open and untouched, and is said on the other side too: the way back', async () => {
    await startSearch(draft())
    await settle()
    rows.push(row(1, { created_at: ago(9) }))
    await useIncidents.getState().load()
    useIncidents.setState({ cache: useIncidents.getState().cache.map((i) => (i.id === MINE ? { ...i, created_at: ago(8) } : i)) })
    openSimilar(id(1), MINE)
    expect(useIncidents.getState().activeIncident(null)?.id).toBe(id(1))
    expect(rows.map((r) => r.status)).toEqual(['active', 'active'])
    expect(server.asked.filter((a) => a.method === 'PATCH' || a.method === 'DELETE')).toEqual([])
    const back = similarSearch(asCompared(incident(id(1))), here().map(asCompared), Date.now(), answeredFor(useSimilar.getState(), id(1)))
    expect(back?.id).toBe(MINE)
  })

  it('a search that went from this phone meanwhile is not opened', () => {
    openSimilar(id(9))
    expect(useIncidents.getState().currentIncidentId).toBeNull()
    expect(useStartDraft.getState().showing).toBe(true)
  })
})

describe('"This is another one"', () => {
  it('holds for that search only, after Start and after a restart too', async () => {
    rows.push(row(1), row(2, { lkp_lat: 29.4 }))
    await useIncidents.getState().load()
    expect(found()).toMatchObject({ id: id(1), more: 1 })
    useSimilar.getState().answerAnother(MINE, id(1))
    expect(found()).toMatchObject({ id: id(2), more: 0 })
    useSimilar.getState().answerAnother(MINE, id(2))
    const done = await startSearch(draft())
    await settle()
    expect(done?.id).toBe(MINE)
    tellOfSimilar(incident(MINE), false, Date.now())
    expect(useAlerts.getState().list).toEqual([])
    expect(JSON.parse(localStorage.getItem('navmate.similar.v1')!).state.notTheSame[MINE]).toEqual([id(1), id(2)])
    // The other way round it is the same answer.
    expect(answeredFor(useSimilar.getState(), id(1)).notTheSame).toEqual([MINE])
  })
})

describe('after Start', () => {
  const open = async () => {
    await startSearch(draft())
    await settle()
    rows.push(row(1), row(2, { lkp_lat: 29.4 }))
    await useIncidents.getState().load()
  }

  it('a crew on another screen is told, once', async () => {
    await open()
    tellOfSimilar(incident(MINE), false, Date.now())
    tellOfSimilar(incident(MINE), false, Date.now())
    const news = useAlerts.getState().list
    expect(news).toHaveLength(1)
    expect(news[0]).toMatchObject({ title: 'Could be the same search', section: 'incident' })
    expect(news[0].body).toMatch(/^A search for a person in the water was opened 4 min ago, 1\.2 nm from yours\. 1 more/)
  })

  it('on a search command has stopped nothing is said', async () => {
    await open()
    tellOfSimilar({ ...incident(MINE), status: 'suspended' }, false, Date.now())
    expect(useAlerts.getState().list).toEqual([])
    expect(useSimilar.getState().told).toEqual({})
  })

  it('what was said stays until it is answered, the others as well; what comes later than 5 minutes is not said', async () => {
    await open()
    tellOfSimilar(incident(MINE), true, Date.now())
    expect(useAlerts.getState().list).toEqual([])
    const later = Date.now() + 30 * 60_000
    const now = (which = MINE) => similarSearch(asCompared(incident(which)), here().map(asCompared), later, answeredFor(useSimilar.getState(), which))
    expect(now()?.id).toBe(id(1))
    useSimilar.getState().answerAnother(MINE, id(1))
    expect(now()?.id).toBe(id(2))
    // The other side was not told in time.
    expect(now(id(1))).toBeNull()
  })
})
