import { describe, expect, it } from 'vitest'
import { haversineNM } from './geo'
import {
  askAboutConditions, currentLkp, incidentTimeAfter, latestConditions, lkpName, MARKER_NOTE, NOT_WATER, readConditions, searchDatum, searchLkp,
  wentInMs, type SearchLkpInput,
} from './searchDatum'
import type { EnvironmentPayload, Incident, LkpPayload, SarRecord } from './types'

const T0 = Date.parse('2026-12-28T06:00:00Z')
const H = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

let n = 0
const rec = (over: Partial<SarRecord>): SarRecord => {
  const id = over.id ?? `r${++n}`
  const at = over.recorded_at ?? iso(T0)
  return {
    id, client_id: id, user_id: 'me', team_id: null, incident_id: 'inc', kind: 'lkp', lat: 29.5, lon: -94.8,
    recorded_at: at, payload: {} as never, note: '', created_at: at, updated_at: at, ...over,
  }
}
/** Seen at `seen`, typed at `typed`, on the server at `synced`. */
const lkp = (id: string, seen: number, typed: number, over: Partial<SarRecord> = {}, synced = typed, payload: Partial<LkpPayload> = {}) =>
  rec({
    id, recorded_at: iso(seen), created_at: iso(synced),
    payload: { source: 'gps', object_type: 'person_in_water', position_error_nm: 0.1, entered_at: iso(typed), ...payload } as LkpPayload,
    ...over,
  })
const env = (at: number, payload: EnvironmentPayload, over: Partial<SarRecord> = {}) =>
  rec({ kind: 'environment', recorded_at: iso(at), payload, ...over })

describe('which of the crew\'s own last known positions is in use', () => {
  it('the one typed in last, whatever time last seen it carries', () => {
    const first = lkp('first', T0, T0 + H)
    expect(currentLkp([first, lkp('same-time', T0, T0 + 2 * H)])!.id).toBe('same-time')
    expect(currentLkp([lkp('earlier', T0 - H, T0 + 2 * H), first])!.id).toBe('earlier')
  })
  it('a second phone that was out of signal does not win by arriving late', () => {
    // Typed 07:00, reached the server 11:00. The correction was typed 08:00.
    const late = lkp('late', T0, T0 + H, {}, T0 + 5 * H)
    const fixed = lkp('fixed', T0, T0 + 2 * H)
    expect(currentLkp([late, fixed])!.id).toBe('fixed')
  })
  it('a phone whose clock runs a day ahead does not win for ever', () => {
    const ahead = lkp('ahead', T0, T0 + 24 * H, {}, T0 + H)
    expect(currentLkp([ahead, lkp('fixed', T0, T0 + 2 * H)])!.id).toBe('fixed')
  })
  it('a record from before the typing time was kept goes by when it was made', () => {
    const old = lkp('old', T0 + 3 * H, T0, {}, T0 + H, { entered_at: undefined })
    expect(currentLkp([old, lkp('new', T0, T0 + 2 * H)])!.id).toBe('new')
  })
  it('deleted ones, and ones with no position, are not used', () => {
    expect(currentLkp([lkp('a', T0, T0, { deleted_at: iso(T0) } as never), lkp('b', T0, T0, { lat: null })])).toBeNull()
  })
})

describe('the crew\'s last known position and the incident\'s', () => {
  const row = (lat: number | null, lon: number | null, at: number | null): SearchLkpInput['incident'] =>
    ({ lkp_lat: lat, lkp_lng: lon, lkp_time: at === null ? null : iso(at), lkp_source: null, incident_time: null }) as Incident
  const mine = lkp('mine', T0, T0)

  it('only one of them: that one, said whose', () => {
    expect(lkpName(searchLkp({ records: [mine], incident: null }).lkp!)).toBe('Your LKP')
    expect(lkpName(searchLkp({ records: [], incident: row(29.6, -94.7, T0) }).lkp!)).toBe('LKP on the incident')
    expect(lkpName(searchLkp({ records: [], incident: row(29.6, -94.7, T0), joined: true }).lkp!)).toBe('Command LKP')
    expect(searchLkp({ records: [], incident: row(null, null, null) }).lkp).toBeNull()
  })
  it('command\'s LKP history is used when the incident row has none', () => {
    const a = searchLkp({ records: [], incident: row(null, null, null), joined: true, commandLkp: { lat: 29.6, lon: -94.7, time: iso(T0), source: 'gps' } as never })
    expect(a.lkp).toMatchObject({ lat: 29.6, owner: 'command' })
  })
  it('the same place and time is one LKP: the record, which says more', () => {
    // 0.0001 degrees of latitude is 0.006 NM.
    expect(searchLkp({ records: [mine], incident: row(29.5001, -94.8, T0) })).toMatchObject({ lkp: { owner: 'crew', errorNM: 0.1 }, other: null })
  })
  it('on this crew\'s own search a moved incident LKP is used, and the old one is still shown', () => {
    const a = searchLkp({ records: [mine], incident: row(29.6, -94.8, T0) })
    expect(a.lkp).toMatchObject({ lat: 29.6, owner: 'incident', objectKey: 'person_in_water', objectAssumed: false })
    expect(a.other).toMatchObject({ lat: 29.5, owner: 'crew' })
  })
  it('on a joined search it is command\'s, unless this crew saw the person later', () => {
    const at = (seen: number) => searchLkp({ records: [lkp('m', seen, T0 + 3 * H)], incident: row(29.6, -94.8, T0 + H), joined: true }).lkp!.owner
    expect(at(T0)).toBe('command')
    expect(at(T0 + 2 * H)).toBe('crew')
  })
  it('a crew that keeps its own is told when the incident\'s moves again', () => {
    const moved = row(29.6, -94.8, T0)
    const kept = { use: 'crew' as const, incidentKey: searchLkp({ records: [mine], incident: moved }).lkp!.key }
    expect(searchLkp({ records: [mine], incident: moved, choice: kept })).toMatchObject({ lkp: { owner: 'crew' }, incidentMoved: false })
    expect(searchLkp({ records: [mine], incident: row(29.7, -94.8, T0), choice: kept })).toMatchObject({ lkp: { owner: 'crew' }, incidentMoved: true })
  })
  it('what an incident does not say is assumed, and marked so, until the crew fills it in', () => {
    const a = searchLkp({ records: [], incident: row(29.6, -94.8, T0) }).lkp!
    expect(a).toMatchObject({ objectAssumed: true, errorAssumed: true })
    const b = searchLkp({ records: [], incident: row(29.6, -94.8, T0), choice: { objectKey: 'life_raft_no_ballast', errorNM: 0.5 } }).lkp!
    expect(b).toMatchObject({ objectAssumed: false, errorAssumed: false, errorNM: 0.5 })
  })
  it('an LKP with no time is not drifted, and says so', () => {
    const l = searchLkp({ records: [], incident: row(29.6, -94.8, null) }).lkp!
    const d = searchDatum(l, [env(T0, { current_toward_deg: 90, current_kts: 2 })], T0 + 5 * H)
    expect(d.driftUnknown).toBe(true)
    expect(d.datum).toEqual({ lat: 29.6, lon: -94.8 })
  })
})

describe('wind, current and water temperature', () => {
  it('each comes from the newest record that has it, with its own time', () => {
    const c = latestConditions([
      env(T0 + 2 * H, { current_toward_deg: 90, current_kts: 1.5 }, { note: MARKER_NOTE }),
      env(T0, { wind_from_deg: 200, wind_kts: 12, current_toward_deg: 45, current_kts: 1, water_temp_c: 14 }),
    ])
    expect(c.wind).toMatchObject({ kts: 12, fromDeg: 200, atMs: T0 })
    expect(c.current).toMatchObject({ kts: 1.5, towardDeg: 90, atMs: T0 + 2 * H, fromMarker: true })
    expect(c.waterTemp).toMatchObject({ c: 14, atMs: T0 })
  })
  it('a wind of 15 kn from nowhere is not a wind; no wind at all is', () => {
    expect(latestConditions([env(T0, { wind_from_deg: null, wind_kts: 15 })]).wind).toBeNull()
    expect(latestConditions([env(T0, { wind_from_deg: null, wind_kts: 0 })]).wind).toMatchObject({ kts: 0 })
  })
})

describe('what the crew typed as conditions', () => {
  const typed = (over: object) =>
    readConditions({ windFrom: '', windKts: '', currentToward: '', currentKts: '', waterTemp: '', ...over }, (f) => ((f - 32) * 5) / 9)
  it('keeps only what was typed', () => {
    expect(typed({ waterTemp: '50' })).toEqual({ payload: { water_temp_c: 10 } })
    expect(typed({ currentToward: '370', currentKts: '1,5' })).toEqual({ payload: { current_toward_deg: 10, current_kts: 1.5 } })
  })
  it('asks for what is missing instead of guessing it', () => {
    expect(typed({ windKts: '15' })).toEqual({ problem: 'Say where the wind blows from' })
    expect(typed({ currentKts: '1' })).toEqual({ problem: 'Say where the current flows to' })
    expect(typed({ windKts: '-3', windFrom: '10' })).toEqual({ problem: 'A speed cannot be below zero' })
    expect(typed({ windKts: 'x' })).toEqual({ problem: 'Use numbers only' })
    expect(typed({})).toEqual({ problem: 'Type what you read first' })
  })
  it('takes only plain numbers', () => {
    for (const windKts of ['8 to 10', '1e3', '0x10', '1,234.5']) expect(typed({ windKts, windFrom: '10' })).toEqual({ problem: 'Use numbers only' })
  })
  it('asks about a current or a wind that is more often a slip than a tide', () => {
    expect(askAboutConditions({ current_kts: 0.85, current_toward_deg: 45, wind_kts: 30, wind_from_deg: 10 })).toBeNull()
    expect(askAboutConditions({ current_kts: 4, current_toward_deg: 45 })).toBeNull()
    expect(askAboutConditions({ current_kts: 8.5, current_toward_deg: 45 })).toBe('You typed a current of 8.5 kn. That is very strong. Is it right?')
    expect(askAboutConditions({ current_kts: 6, current_toward_deg: 45, wind_kts: 120, wind_from_deg: 0 })).toContain('a current of 6 kn and a wind of 120 kn')
  })
  it('refuses a water temperature no water has: the wrong unit, or a slip', () => {
    // 28 °F is sea ice, 550 °F a missed point. 32 and 90 °F are real.
    expect(typed({ waterTemp: '550' })).toEqual({ problem: NOT_WATER })
    expect(typed({ waterTemp: '20' })).toEqual({ problem: NOT_WATER })
    expect(typed({ waterTemp: '32' })).toEqual({ payload: { water_temp_c: 0 } })
    expect(typed({ waterTemp: '90' })).not.toHaveProperty('problem')
  })
})

describe('when they went into the water', () => {
  const on = (records: SarRecord[], incident_time: string | null, joined = false) => {
    const incident = { lkp_lat: null, lkp_lng: null, lkp_time: null, lkp_source: null, incident_time }
    return wentInMs(searchLkp({ records, incident, joined }).lkp, incident_time)
  }
  const typed = (at: number) => [lkp('a', T0, T0, {}, T0, { time_in_water: iso(at) })]

  it('what the crew typed, or the incident\'s when it typed none', () => {
    expect(on(typed(T0 - H), null)).toBe(T0 - H)
    expect(on([lkp('a', T0, T0)], iso(T0 - 2 * H))).toBe(T0 - 2 * H)
    expect(on([], iso(T0))).toBe(T0)
    expect(on([lkp('a', T0, T0)], null)).toBeNull()
  })
  it('a time command corrected afterwards counts, so the two clocks agree', () => {
    // Typed 1 h before; recording it wrote that on the incident. Corrected there since.
    expect(on(typed(T0 - H), iso(T0 - 2 * H))).toBe(T0 - 2 * H)
    expect(on(typed(T0 - H), iso(T0 - H / 2))).toBe(T0 - H / 2)
    // Joined: the crew's time never reached the incident. The earlier one is used.
    expect(on(typed(T0 - H), iso(T0 - 2 * H), true)).toBe(T0 - 2 * H)
    expect(on(typed(T0 - H), iso(T0 - H / 2), true)).toBe(T0 - H)
  })
  it('a position corrected to an earlier time takes the clock back with it', () => {
    // First typed as 06:00, which became the incident's time. It was 04:00.
    const fixed = [lkp('first', T0, T0 + H), lkp('fixed', T0 - 2 * H, T0 + 2 * H)]
    expect(on(fixed, iso(T0))).toBe(T0 - 2 * H)
    expect(incidentTimeAfter(iso(T0), { recorded_at: iso(T0 - 2 * H) })).toBe(iso(T0 - 2 * H))
  })
  it('a later sighting does not start the clock again, and a typed time always counts', () => {
    expect(incidentTimeAfter(iso(T0), { recorded_at: iso(T0 + H) })).toBe(iso(T0))
    expect(incidentTimeAfter(null, { recorded_at: iso(T0) })).toBe(iso(T0))
    expect(incidentTimeAfter(iso(T0), { recorded_at: iso(T0 - H), time_in_water: iso(T0 + H) })).toBe(iso(T0 + H))
  })
})

it('the tide turns: each current moves the datum for its own hours only', () => {
  // By hand: 1 kn east for 3 h, then 1 kn west for 2 h, is 1 NM east.
  const l = searchLkp({ records: [lkp('l', T0, T0)], incident: null }).lkp!
  const d = searchDatum(l, [
    env(T0 + 3 * H, { current_toward_deg: 270, current_kts: 1 }),
    env(T0, { current_toward_deg: 90, current_kts: 1 }),
  ], T0 + 5 * H)
  expect(haversineNM(29.5, -94.8, d.datum.lat, d.datum.lon)).toBeCloseTo(1, 3)
  expect(d.datum.lon).toBeGreaterThan(-94.8)
  // The error follows the 5 NM travelled: sqrt(0.1² + nav² + 1.5²), not 0.3.
  expect(d.totalErrorNM).toBeGreaterThan(1.5)
})
