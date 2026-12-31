/**
 * From the start button to command's tables: a search started and filled in
 * with and without signal. The server here keeps its own tables and its own
 * rules; what the stores claim is checked against those, never against a store.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import { countStates } from '@/lib/wizard/answerStates.js'
import { emptyStart, pickKind, setPlace, setWhen, type StartDraft } from '@/lib/wizard/start'
import { flushAll } from '@/lib/syncAll'
import type { Incident } from '@/lib/types'
import { answersAbout, saveAnswer, sendPlace, undoAnswer } from './saveAnswer'
import { startSearch } from './startSearch'
import { useAuth } from './useAuth'
import { entriesOf, useAnswers } from './useAnswers'
import { useIncidents } from './useIncidents'
import { useSarRecords } from './useSarRecords'
import { useStartDraft } from './useStartDraft'
import { useTeams } from './useTeams'
import { peopleOf, useVictims } from './useVictims'

type Row = Record<string, unknown>
const BOSS = '22222222-2222-4222-8222-222222222222'
let tables: Record<string, Row[]> = {}
let clock = 0
let on: string[] = []
const stamp = () => new Date(Date.parse('2026-08-01T10:00:00Z') + ++clock * 1000).toISOString()

/** What this table would do: ids are unique, the search's row is its owner's, and a change bumps the clock. */
function database(a: Asked): Reply | undefined {
  if (a.table === 'rpc/navmate_join_incident') {
    on.push((a.body as { p_incident_id: string }).p_incident_id)
    return { status: 200, body: 'joined' }
  }
  if (!['incidents', 'victims', 'timeline_events'].includes(a.table)) return undefined
  const all = (tables[a.table] ??= [])
  const q = new URLSearchParams(a.query)
  const eq = [...q].filter(([k, v]) => v.startsWith('eq.') && k !== 'select').map(([k, v]) => [k, v.slice(3)])
  const note = /medical_conditions=cs\.\{"?([^"}]*)/.exec(a.query)?.[1]
  const hit = all.filter((r) => eq.every(([k, v]) => String(r[k]) === v) && (!note || ((r.medical_conditions ?? []) as string[]).includes(note)))
  if (a.method === 'GET') {
    // Only what was asked for, and `details->x` as a column x.
    const columns = (q.get('select') ?? '').split(',').map((c) => c.trim())
    const shape = (r: Row) => Object.fromEntries(columns.map((c) => (c.includes('->') ? [c.split('->')[1], (r.details as Row)?.[c.split('->')[1]] ?? null] : [c, r[c] ?? null])))
    const one = /^(id=eq)/.test(a.query.replace(/^\?/, '').split('&').find((x) => x.startsWith('id=')) ?? '')
    return { status: 200, body: a.table === 'incidents' && one ? (hit[0] ? shape(hit[0]) : null) : hit.map(shape) }
  }
  if (a.method === 'PATCH') {
    const mine = a.table === 'incidents' ? hit.filter((r) => r.created_by === ME) : hit
    for (const r of mine) Object.assign(r, a.body as Row, { updated_at: stamp() })
    return { status: 200, body: mine.map((r) => ({ id: r.id })) }
  }
  const row = a.body as Row
  const parent = (tables.incidents ?? []).some((i) => i.id === row.incident_id)
  if (a.table !== 'incidents' && !parent) return { status: 403, body: { code: '42501', message: 'no such search' } }
  if (all.some((r) => r.id === row.id)) return a.prefer.includes('ignore-duplicates') ? { status: 201 } : { status: 409, body: { code: '23505', message: 'duplicate key' } }
  all.push({ created_at: stamp(), updated_at: stamp(), ...(a.table === 'incidents' ? { created_by: ME } : {}), ...row })
  return { status: 201 }
}

const signal = (onLine: boolean) => vi.stubGlobal('navigator', { onLine })
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 5)) }
const INC = 'a0000000-0000-4000-8000-000000000001'
const WHO = 'b0000000-0000-4000-8000-000000000001'
const draft = (type = 'missing_person_piw'): StartDraft =>
  setWhen(setPlace(pickKind(emptyStart(INC, WHO), type), { lat: 29.35, lon: -94.75 }, { way: 'gps', accuracyM: 8 }), 'minus_30', Date.now())
const incident = () => useIncidents.getState().visible().find((i) => i.id === INC) as Incident
const about = () => answersAbout(incident(), peopleOf(useVictims.getState(), INC), entriesOf(useAnswers.getState(), INC))
const state = (key: string) => about().states.find((s) => s.key === key)!
const kinds = () => (tables.timeline_events ?? []).map((e) => (e.details as Row).kind)

/** A search command runs, that this crew joined. */
async function commands(over: Row = {}) {
  tables.incidents = [{
    id: INC, client_id: null, team_id: null, incident_number: 'INC-9', incident_type: 'missing_person_piw', incident_name: 'Bay search', urgency_level: null,
    status: 'active', lkp_lat: 29.3, lkp_lng: -94.7, lkp_time: '2026-08-01T08:00:00.000Z', lkp_source: 'eyewitness', details: { activityDescription: 'fishing', reporterContact: '555 0100' },
    created_by: BOSS, created_at: '2026-08-01T08:10:00.000Z', updated_at: '2026-08-01T08:10:00.000Z', ...over,
  }]
  tables.victims = [{ id: WHO, incident_id: INC, status: 'missing', name: 'Ana', has_life_jacket: null, medical_conditions: ['asthma'], created_at: '2026-08-01T08:10:00.000Z', updated_at: '2026-08-01T08:10:00.000Z' }]
  useIncidents.setState({ currentIncidentId: INC })
  await useIncidents.getState().refresh(INC)
  if (!incident()) await useIncidents.getState().load()
  await useIncidents.getState().refresh(INC)
  await useVictims.getState().load(INC)
  await useAnswers.getState().load(INC)
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  signal(true)
  server.reset()
  server.answer = database
  tables = {}
  on = []
  localStorage.clear()
  useAuth.setState({ user: { id: ME }, profile: { call_sign: 'Unit 1' } } as never)
  useTeams.setState({ activeTeamId: null } as never)
  useIncidents.setState({ cache: [], pending: [], failed: [], currentIncidentId: null, ownerId: ME, syncing: false })
  useSarRecords.setState({ cache: [], pending: [], failed: [], ownerId: ME, syncing: false } as never)
  useVictims.getState().clearLocal()
  useVictims.setState({ syncing: false, ownerId: ME })
  useAnswers.getState().clearLocal()
  useAnswers.setState({ syncing: false, ownerId: ME })
})

describe('start', () => {
  it('a second press, at once or later, does not make a second search', async () => {
    await Promise.all([startSearch(draft()), startSearch(draft())])
    await startSearch(draft())
    await settle()
    expect(tables.incidents).toHaveLength(1)
    expect(tables.victims).toHaveLength(1)
    expect(kinds()).toEqual(['start'])
  })

  it('the search goes first, then its person, then the entry, all without waiting for the next round', async () => {
    await startSearch(draft())
    await settle()
    const order = server.asked.filter((a) => a.method === 'POST' && ['incidents', 'victims', 'timeline_events'].includes(a.table)).map((a) => a.table)
    expect(order).toEqual(['incidents', 'victims', 'timeline_events'])
    expect(tables.victims[0]).toMatchObject({ id: WHO, incident_id: INC, status: 'missing', has_life_jacket: null, name: null, gender: null })
    expect(tables.incidents[0]).toMatchObject({ id: INC, lkp_source: 'field_gps', urgency_level: null, incident_time: null })
  })

  it('closing the screen keeps the draft, after a restart too', async () => {
    useStartDraft.getState().open()
    useStartDraft.getState().change((d) => pickKind(d, 'missing_vessel'))
    useStartDraft.getState().close()
    expect(localStorage.getItem('navmate.startsearch.v1')).toContain('missing_vessel')
    useStartDraft.getState().clear()
  })
})

describe('no signal', () => {
  it('starts, takes five answers and a correction, and command gets all of it once and in order', async () => {
    signal(false)
    const made = await startSearch(draft())
    expect(made?.incident_number).toMatch(/^INC-\d{6}-/)
    await saveAnswer(INC, { key: 'hasLifeJacket', personId: WHO, value: true })
    await saveAnswer(INC, { key: 'age', personId: WHO, value: '45', about: true })
    await saveAnswer(INC, { key: 'incidentTime', value: incident().lkp_time, about: true })
    await saveAnswer(INC, { key: 'activity', value: 'swimming' })
    await saveAnswer(INC, { key: 'injuries', personId: WHO, value: null })
    await saveAnswer(INC, { key: 'hasLifeJacket', personId: WHO, value: false, saidBy: 'the brother' })
    expect(server.asked.filter((a) => a.method !== 'GET')).toEqual([])

    // What the phone shows, and what it has written down in case it is switched off now.
    expect(state('hasLifeJacket')).toMatchObject({ state: 'known', value: false })
    expect(state('injuries').state).toBe('not_known')
    const kept = JSON.parse(localStorage.getItem('navmate.answers.v1')!).state.pending as { row: Row }[]
    expect(kept.map((o) => (o.row.details as Row).key ?? 'start')).toEqual(['start', 'hasLifeJacket', 'age', 'incidentTime', 'activity', 'injuries', 'hasLifeJacket'])
    expect(JSON.stringify(kept.at(-1))).toContain('the brother')

    signal(true)
    await flushAll()
    await settle()
    await flushAll()
    await settle()
    expect(tables.incidents).toHaveLength(1)
    expect(tables.victims).toHaveLength(1)
    expect(tables.victims[0]).toMatchObject({ has_life_jacket: false, age: 45 })
    expect(tables.incidents[0]).toMatchObject({ activity_at_incident: 'swimming', incident_time: incident().lkp_time })
    const entries = tables.timeline_events
    expect(entries.map((e) => (e.details as Row).key ?? 'start')).toEqual(['start', 'hasLifeJacket', 'age', 'incidentTime', 'activity', 'injuries', 'hasLifeJacket'])
    expect(new Set(entries.map((e) => e.id)).size).toBe(7)
    expect([...entries].sort((a, b) => Date.parse(String(a.created_at)) - Date.parse(String(b.created_at)))).toEqual(entries)
    // The correction says what it was before, and who said so.
    expect(entries.at(-1)!.details).toMatchObject({ from: { state: 'known', value: true }, saidBy: 'the brother', by: { id: ME, label: 'Unit 1' } })
    expect([useIncidents, useVictims, useAnswers].map((s) => (s.getState() as { pending: unknown[] }).pending.length)).toEqual([0, 0, 0])
  })

  it('an answer that came in while its receipt was lost is not sent as a second one', async () => {
    await startSearch(draft())
    await settle()
    let drop = true
    server.answer = (a) => {
      const reply = database(a)
      if (a.table === 'timeline_events' && a.method === 'POST' && drop) {
        drop = false
        return new Error('lost')
      }
      return reply
    }
    await saveAnswer(INC, { key: 'hasLifeJacket', personId: WHO, value: true })
    await settle()
    await flushAll()
    await settle()
    // Sent twice, under one id.
    const ids = server.asked.filter((a) => a.table === 'timeline_events' && a.method === 'POST').map((a) => (a.body as Row).id)
    expect([ids.length, new Set(ids).size]).toEqual([3, 2])
    expect(useAnswers.getState().pending).toHaveLength(0)
    expect(useAnswers.getState().failed).toHaveLength(0)
    expect(kinds()).toEqual(['start', 'answer'])
  })
})

describe('correcting', () => {
  it('undo puts the row back, and the record keeps both', async () => {
    await startSearch(draft('missing_vessel'))
    await settle()
    const first = await saveAnswer(INC, { key: 'watercraftType', value: 'kayak' })
    const second = await saveAnswer(INC, { key: 'watercraftType', value: 'canoe' })
    await settle()
    expect((tables.incidents[0].details as Row).watercraftType ?? tables.incidents[0].vessel_type).toBe('canoe')
    await undoAnswer(second!)
    await settle()
    expect((tables.incidents[0].details as Row).watercraftType ?? tables.incidents[0].vessel_type).toBe('kayak')
    expect(state('watercraftType')).toMatchObject({ state: 'known', value: 'kayak', by: { id: ME } })
    await undoAnswer(first!)
    await settle()
    expect(state('watercraftType').state).toBe('not_asked')
    expect(kinds()).toEqual(['start', 'answer', 'answer', 'undo', 'undo'])
  })

  it('undo does not take back what somebody else has said since', async () => {
    await startSearch(draft())
    await settle()
    const mine = await saveAnswer(INC, { key: 'hasLifeJacket', personId: WHO, value: true })
    await settle()
    Object.assign(tables.victims[0], { has_life_jacket: false, life_jacket_type: null })
    await useVictims.getState().load(INC)
    await undoAnswer(mine!)
    await settle()
    expect(tables.victims[0].has_life_jacket).toBe(false)
  })

  it('an answer about the search leaves what command wrote beside it', async () => {
    await startSearch(draft())
    await settle()
    // Command adds something this phone has not read.
    Object.assign(tables.incidents[0], { details: { ...(tables.incidents[0].details as Row), searchNotes: 'from command' }, updated_at: stamp() })
    await saveAnswer(INC, { key: 'activityDescription', value: 'spearfishing' })
    await settle()
    expect(tables.incidents[0].details).toMatchObject({ searchNotes: 'from command', activityDescription: 'spearfishing', positionSource: 'gps_device' })
  })
})

describe('a search command runs', () => {
  it('opens with what is there, marked as entered earlier, and nothing made up', async () => {
    await commands()
    const a = about()
    expect(a.read).toBe(true)
    expect(state('when')).toMatchObject({ state: 'known', at: null })
    expect(state('activityDescription')).toMatchObject({ state: 'known', value: 'fishing' })
    expect(state('hasLifeJacket').state).toBe('not_asked')
    expect(countStates(a.states).not_known).toBe(0)
  })

  it('about a person: the row and an entry. About the search: an entry for command to decide, and the row untouched', async () => {
    await commands()
    const before = structuredClone(tables.incidents[0])
    const jacket = await saveAnswer(INC, { key: 'hasLifeJacket', personId: WHO, value: true })
    const time = await saveAnswer(INC, { key: 'when', value: '2026-08-01T07:30:00.000Z', saidBy: 'harbor master' })
    await settle()
    expect(jacket?.proposal).toBe(false)
    expect(tables.victims[0].has_life_jacket).toBe(true)
    expect(time?.proposal).toBe(true)
    expect(tables.incidents[0]).toEqual(before)
    expect(server.asked.some((a) => a.table === 'incidents' && a.method !== 'GET')).toBe(false)
    expect(tables.timeline_events.map((e) => [(e.details as Row).key, (e.details as Row).proposal ?? false])).toEqual([['hasLifeJacket', false], ['when', true]])
    // The phone goes on showing what command has.
    expect(state('when').value).toBe('2026-08-01T08:00:00.000Z')
  })

  it('a place goes as a last known position with its time, and no accuracy nobody gave', async () => {
    await commands()
    await sendPlace(incident(), { lat: 29.31, lng: -94.72, radiusNm: null, exact: false, words: null }, { gps: false, atMs: Date.parse('2026-08-01T08:00:00Z'), note: '' })
    await sendPlace(incident(), { lat: 29.32, lng: -94.73, radiusNm: 2, exact: false, words: null }, { gps: false, atMs: Date.parse('2026-08-01T08:30:00Z'), note: '' })
    await settle()
    const [a, b] = server.sent('sar_records') as unknown as { payload: Row; recorded_at: string; incident_id: string }[]
    expect(a).toMatchObject({ kind: 'lkp', incident_id: INC, recorded_at: '2026-08-01T08:00:00.000Z' })
    expect(a.payload).not.toHaveProperty('position_error_nm')
    expect(b.payload.position_error_nm).toBe(2)
  })

  it('a medical answer is added to the list command has, and neither the list nor a phone number stays on this phone', async () => {
    await commands()
    const said = await saveAnswer(INC, { key: 'medicalNotes', personId: WHO, value: 'takes insulin' })
    await saveAnswer(INC, { key: 'reporterPhone', value: '555 0199' })
    await settle()
    expect(said?.undo).toBe(false)
    expect(JSON.stringify(tables.victims[0].medical_conditions)).toMatch(/asthma.*takes insulin/)
    expect(JSON.stringify(tables.timeline_events)).toContain('555 0199')
    const phone = [...Array(localStorage.length).keys()].map((i) => localStorage.getItem(localStorage.key(i)!)).join()
    for (const secret of ['555 0199', '555 0100', 'takes insulin', 'asthma']) expect(phone).not.toContain(secret)
  })
})

describe('a search an older version opened', () => {
  it('with more answers than the server hands out at once, the newest ones are here', async () => {
    await commands()
    const old = Date.parse('2026-08-01T09:00:00Z')
    tables.timeline_events = Array.from({ length: 1001 }, (_, i) => ({
      id: `e${i}`, incident_id: INC, event_type: 'note_added', description: '', recorded_by: BOSS, created_at: new Date(old + i * 1000).toISOString(),
      details: { kind: 'answer', v: 1, key: 'peopleCount', personId: null, state: 'known', value: i + 1 },
    }))
    server.answer = (a) => {
      const r = database(a)
      if (a.method !== 'GET' || a.table !== 'timeline_events') return r
      const down = /order=created_at\.desc/.test(decodeURIComponent(a.query)) ? -1 : 1
      return { status: 200, body: (r as { body: Row[] }).body.sort((x, y) => down * String(x.created_at).localeCompare(String(y.created_at))).slice(0, 1000) }
    }
    await useAnswers.getState().load(INC)
    expect(entriesOf(useAnswers.getState(), INC).at(-1)?.details.value).toBe(1001)
  })

  it('"they went in then" keeps the time they were seen: it is not asked again', async () => {
    const at = '2026-08-01T08:00:00.000Z'
    await commands({ created_by: ME, incident_time: null, time_last_alive: null, details: {} })
    expect(state('when')).toMatchObject({ state: 'known', value: at })
    await saveAnswer(INC, { key: 'incidentTime', value: at })
    await settle()
    expect(tables.incidents[0]).toMatchObject({ lkp_time: at, incident_time: at, time_last_alive: at, details: { lastSeenTime: at } })
    expect(state('when')).toMatchObject({ state: 'known', value: at })
    expect(state('incidentTime')).toMatchObject({ state: 'known', value: at })
  })
})
