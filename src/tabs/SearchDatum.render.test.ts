import { describe, it, expect, vi, beforeEach } from 'vitest'

/*
 * The Datum and Search pattern screens, the survival strip and the four steps,
 * rendered to HTML with the records a crew would have on the phone. They are
 * four views of one search, so they must work from the same last known
 * position, the same wind and current, and the same datum.
 */

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as { localStorage?: Storage }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  } as Storage
  ;(globalThis as Record<string, unknown>).window = globalThis
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
})

vi.mock('zustand', async (orig) => {
  const real = await orig<typeof import('zustand')>()
  const { createStore } = await import('zustand/vanilla')
  const make = (init: never) => {
    const api = createStore(init)
    const hook = (sel: (s: unknown) => unknown = (x) => x) => sel(api.getState())
    return Object.assign(hook, api)
  }
  const create = (init?: never) => (init ? make(init) : make)
  return { ...real, create }
})

// Nothing here waits to be sent, and the hook behind this card needs a browser.
vi.mock('@/components/NotAccepted', () => ({ NotAccepted: () => null }))

import { createElement, type FunctionComponent } from 'react'
import { renderToString } from 'react-dom/server'
import { toDD } from '@/lib/coords'
import { useCoordFormat } from '@/store/useCoordFormat'
import { projectPosition } from '@/lib/sar'
import type { EnvironmentPayload, Incident, LkpPayload, SarRecord } from '@/lib/types'
import { useAuth } from '@/store/useAuth'
import { useCommandDrift } from '@/store/useCommandDrift'
import { useCommandConditions } from '@/store/useCommandConditions'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useSearchAreas } from '@/store/useSearchAreas'
import { useSearchPlan, type PatternChoices } from '@/store/useSearchPlan'
import { useSection } from '@/store/useSection'
import { useTracker } from '@/store/useTracker'
import { useVictims } from '@/store/useVictims'
import { useSearchPicture } from '@/hooks/useSearchDatum'
import { PatternSteerBanner } from '@/components/PatternSteer'
import { SearchSteps } from '@/components/SearchSteps'
import { SurvivalBanner } from '@/components/SurvivalBanner'
import { SurvivalCard } from '@/components/SurvivalCard'
import { expandingSquare } from '@/lib/search'
import { DatumTab } from '@/tabs/DatumTab'
import { SearchTab } from '@/tabs/SearchTab'

const ME = 'me'
const MIN = 60_000
const H = 60 * MIN
const iso = (ms: number) => new Date(ms).toISOString()
const NOW = Date.now()

let n = 0
function rec(over: Partial<SarRecord>): SarRecord {
  const id = `r${++n}`
  const at = over.recorded_at ?? iso(NOW)
  return {
    id, client_id: id, user_id: ME, team_id: null, incident_id: null, kind: 'lkp', lat: null, lon: null,
    recorded_at: at, payload: {} as never, note: '', created_at: at, updated_at: at, ...over,
  }
}
/** An LKP: where, when last seen, when it was typed in. */
function lkp(lat: number, lon: number, seenMs: number, typedMs: number, over: Partial<LkpPayload> = {}, row: Partial<SarRecord> = {}) {
  return rec({
    lat, lon, recorded_at: iso(seenMs), created_at: iso(typedMs),
    payload: { source: 'gps', object_type: 'person_in_water', position_error_nm: 0.1, entered_at: iso(typedMs), ...over } as LkpPayload,
    ...row,
  })
}
const conditions = (atMs: number, payload: EnvironmentPayload, row: Partial<SarRecord> = {}) =>
  rec({ kind: 'environment', recorded_at: iso(atMs), payload, ...row })

function incident(over: Partial<Incident> = {}): Incident {
  return {
    id: 'inc', client_id: 'inc', team_id: null, incident_number: 'INC-1', incident_type: 'missing_person_piw',
    incident_name: '', urgency_level: 'high', status: 'active', lkp_lat: null, lkp_lng: null, lkp_time: null,
    lkp_source: null, incident_time: null, time_last_alive: null, summary: '', created_by: ME,
    created_at: iso(NOW - 5 * H), updated_at: iso(NOW - 5 * H), ...over,
  }
}

function put(records: SarRecord[], inc: Incident | null = null) {
  useSarRecords.setState({ cache: records, pending: [], failed: [] })
  useIncidents.setState({ cache: inc ? [inc] : [], pending: [], failed: [], currentIncidentId: inc?.id ?? null })
}
const html = (el: FunctionComponent<never>, props: object = {}) =>
  renderToString(createElement(el as FunctionComponent, props)).replace(/<!-- -->/g, '')
const datumScreen = () => html(DatumTab as never, { section: 'datum' })
const patternScreen = () => html(SearchTab as never)
/** The crew has chosen decimal degrees here (beforeEach). */
const at = (p: { lat: number; lon: number }) => `${toDD(p.lat)}, ${toDD(p.lon)}`

beforeEach(() => {
  n = 0
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
  useTracker.setState({ fix: null } as never)
  useCoordFormat.setState({ format: 'dd' })
  useSearchAreas.setState({ lkpByIncident: {} })
  useSearchPlan.getState().reset()
  useVictims.setState({ people: {}, pending: [], failed: [] })
  put([])
})

describe('which last known position the search works from', () => {
  const OLD = { lat: 29.5, lon: -94.8 }
  const FIXED = { lat: 29.6, lon: -94.7 }

  it('a corrected position, same time last seen: both screens move to it', () => {
    const seen = NOW - H
    // The store lists newest "last seen" first and keeps this order on a tie.
    put([lkp(OLD.lat, OLD.lon, seen, NOW - 50 * MIN), lkp(FIXED.lat, FIXED.lon, seen, NOW - 5 * MIN)])
    expect(datumScreen()).toContain(at(FIXED))
    expect(patternScreen()).toContain(at(FIXED))
    expect(patternScreen()).not.toContain(at(OLD))
  })

  it('a correction to an earlier time last seen is still the one used', () => {
    put([lkp(OLD.lat, OLD.lon, NOW - H, NOW - 50 * MIN), lkp(FIXED.lat, FIXED.lon, NOW - 2 * H, NOW - 5 * MIN)])
    expect(datumScreen()).toContain(at(FIXED))
    expect(patternScreen()).toContain(at(FIXED))
  })
})

describe('how good the last known position is', () => {
  it('says which figures are our own, and offers 15 NM for a boat that does not know where it is', () => {
    const form = datumScreen()
    expect(form).toContain('Boat, position not known well')
    expect(form).toMatch(/1.0 NM for a witness and 2.5 NM for an estimate are this app&#x27;s own starting figures, not published ones/)
    expect(form).toMatch(/Coast Guard counts 15 NM for a boat when nobody knows how it finds its position/)
    // Nobody has chosen yet: a witness, as before.
    expect(form).toMatch(/aria-pressed="true"[^>]*>Witness</)
  })
  it('an incident that does not say how good its position is: the same words', () => {
    put([], incident({ lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: iso(NOW - H) }))
    expect(datumScreen()).toMatch(/The error is this app&#x27;s own starting figure; the Coast Guard counts 15 NM/)
    put([], incident({ lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: iso(NOW - H), lkp_source: 'gps_device' }))
    expect(datumScreen()).not.toContain('own starting figure')
  })
})

describe('a drift marker that was picked up', () => {
  const T = NOW - H
  const north = (metres: number) => 29.5 + metres / 1852 / 60
  const marker = (metres: number, minutes: number, samples: object[] = []) => {
    const kts = metres / 1852 / (minutes / 60)
    return rec({
      kind: 'drift_marker', lat: 29.5, lon: -94.8, recorded_at: iso(T),
      payload: {
        marker_type: 'orange', samples,
        deploy: { lat: 29.5, lon: -94.8, time: iso(T), accuracy_m: 5 },
        retrieve: { lat: north(metres), lon: -94.8, time: iso(T + minutes * MIN), accuracy_m: 5 },
        set_deg: 0, drift_kts: kts, distance_nm: metres / 1852, hours: minutes / 60,
      } as never,
    })
  }
  const USE = 'Use as current'

  it('offers a drift it can believe as the current', () => {
    put([marker(926, 30)])
    expect(datumScreen()).toContain('drift 1.00 kn')
    expect(datumScreen()).toContain(USE)
  })

  it('says why there is none, and offers nothing to use, after a few seconds or a jumped position', () => {
    put([marker(9, 0.1)])
    expect(datumScreen()).toContain('not moved further than the position is accurate')
    expect(datumScreen()).not.toContain(USE)
    put([marker(18_600, 30)])
    expect(datumScreen()).toContain('faster than any current')
    expect(datumScreen()).not.toContain('drift 20.1')
    expect(datumScreen()).not.toContain(USE)
  })

  it('offers the last reading taken in the water instead, and says that is what it is', () => {
    const s = { lat: north(500), lon: -94.8, time: iso(T + 15 * MIN), set_deg: 0, drift_kts: 1.12, distance_nm: 0.27, hours: 0.25 }
    put([marker(18_600, 30, [s])])
    expect(datumScreen()).toMatch(/Last reading in the water: set .* drift 1\.12 kn/)
    expect(datumScreen()).toContain(USE)
  })
})

describe('how wide a strip a lookout covers', () => {
  const W = { lat: 29.5, lon: -94.8 }
  const seen = (visibilityNM: number | null, over: Partial<PatternChoices> = {}, windKts = 5, objectType = 'person_in_water') => {
    put([
      lkp(W.lat, W.lon, NOW - H, NOW - H, { object_type: objectType }),
      conditions(NOW - H, { current_toward_deg: 90, current_kts: 0.5, wind_from_deg: 180, wind_kts: windKts }),
    ])
    useSearchPlan.getState().setPattern(null, { sea: 'calm', night: false, code: 'PS', visibilityNM, ...over })
    return patternScreen()
  }
  const pod = (html: string) => Number(/POD (\d+) %/.exec(html)![1])

  it('narrows the strip, tightens the spacing, and says what the figure is', () => {
    const clear = seen(null)
    // Table H-19, a person from a small boat: 0.3 NM. It said 0.4.
    expect(clear).toContain('Sweep width, the strip a lookout covers: 0.30 NM')
    expect(clear).toContain('How far you can see is not entered, so this is for clear weather')
    expect(clear).toMatch(/Coast Guard tables for a small boat \(COMDTINST 16130.2I, February 2026, Tables H-19 and H-10\)/)

    const mist = seen(3)
    expect(mist).toContain('Sweep width, the strip a lookout covers: 0.20 NM')
    expect(mist).toMatch(/seeing 3 NM.*Tables H-19 and H-10/)

    const fog = seen(0.5)
    expect(fog).toContain('Sweep width, the strip a lookout covers: 0.10 NM')
    expect(fog).toMatch(/Nothing is published under 1 NM.*our own estimate/)
  })

  it('lowers the chance of finding them when the spacing stays as it was', () => {
    useSearchPlan.getState().setPattern(null, { spacing: '0.4' })
    // C = 0.3, 0.2 and 0.1 over 0.4: 53, 39 and 22 %.
    expect(pod(seen(null))).toBe(53)
    expect(pod(seen(3))).toBe(39)
    expect(pod(seen(0.5))).toBe(22)
  })

  it('lanes 0.1 NM apart for a person, and says which of the two rules that is', () => {
    const person = seen(null)
    expect(person).toContain('placeholder="0.1"')
    expect(person).toMatch(/Suggested: 0.1 NM, the Coast Guard&#x27;s first-search rule for a person in the water, when command has given no plan/)
    expect(person).toContain('one sweep width apart, gives 0.3 NM')
    // C = 0.3 / 0.1 = 3: 95 %.
    expect(pod(person)).toBe(95)
    const raft = seen(null, {}, 5, 'life_raft_shallow')
    expect(raft).toContain('placeholder="2.3"')
    expect(raft).toContain('general rule: lanes one sweep width apart')
  })

  it('wider in proportion where the position is less sure', () => {
    put([
      lkp(W.lat, W.lon, NOW - H, NOW - H, { source: 'witness', position_error_nm: 1 }),
      conditions(NOW - H, { current_toward_deg: 90, current_kts: 0.5, wind_from_deg: 180, wind_kts: 5 }),
    ])
    useSearchPlan.getState().setPattern(null, { sea: 'calm', night: false, code: 'PS', visibilityNM: null })
    // Leeway 0.96 % of 5 kn = 0.048 kn north, current 0.5 east: 0.502 NM in the
    // hour. E = root of 1 + 0.01 + (0.3 x 0.502) squared = 1.016, and 0.2 x E = 0.2.
    expect(patternScreen()).toMatch(/Suggested: 0.2 NM, the Coast Guard&#x27;s first-search rule[^.]*, wider here because the position is less sure/)
  })

  it('a wind that was read takes its half off, and says so', () => {
    const windy = seen(null, {}, 20)
    expect(windy).toContain('Sweep width, the strip a lookout covers: 0.15 NM')
    expect(windy).toMatch(/The wind, 20 kn read at [^,]+, has taken half of it off/)
    // Already off for the sea: once, not twice.
    const both = seen(null, { sea: 'moderate' }, 20)
    expect(both).toContain('Sweep width, the strip a lookout covers: 0.15 NM')
    expect(both).not.toContain('The wind, 20 kn')
  })

  it('at night: a tenth, gaps between the closest lanes there are, and the lower chance', () => {
    const dark = seen(null, { night: true })
    // 0.03 NM x 2025.4 yards.
    expect(dark).toContain('Sweep width, the strip a lookout covers: 61 yards (0.03 NM)')
    expect(dark).toContain('at most a tenth of the daylight width')
    expect(dark).toMatch(/Suggested: 0.1 NM, the closest a boat can steer. A lookout covers only 61 yards here/)
    // C = 0.03 / 0.1: 26 %.
    expect(pod(dark)).toBe(26)
    // Half of that in 20 kn of wind. It read "0.01 NM (30 yards)"; 0.01 NM is 20 yards.
    expect(seen(null, { night: true }, 20)).toContain('covers: 30 yards (0.015 NM)')
  })

  it('no drift to size the area from: the lanes follow how far out the crew says to search', () => {
    // The radius searched is 1.1 x the probable error, so 3 NM is an error of
    // 2.7 and 1 NM one of 0.9. The 0.1 NM rule is for an error up to 0.5 NM: with
    // it a 3 NM circle took 244 NM of track and a third of it was left out.
    const around = (radius: string) => {
      put([lkp(W.lat, W.lon, NOW - H, NOW - H)])
      useSearchPlan.getState().setPattern(null, { sea: 'calm', night: false, code: 'PS', visibilityNM: null, radius })
      return patternScreen()
    }
    expect(around('0.5')).toContain('placeholder="0.1"')
    expect(around('1')).toContain('placeholder="0.18"')
    const wide = around('3')
    expect(wide).toContain('placeholder="0.3"')
    expect(wide).toContain('Covers the whole area')
    expect(wide).not.toContain('The rest is not searched')
  })

  it('a sector search gives its chance, with legs of twice the sweep width', () => {
    const vs = seen(null, { code: 'VS' })
    expect(vs).toContain('placeholder="0.6"')
    expect(vs).toContain('twice the sweep width (2 NM at the most) where that is further')
    // 1 - e^(-2.86 x 0.3 / 0.6) = 76 %; with the 2 NM legs it used to ask for, 35 %.
    expect(pod(vs)).toBe(76)
    expect(pod(seen(null, { code: 'VS', sectorRadius: '2' }))).toBe(35)
  })
})

describe('the coordinate format chosen in Settings', () => {
  it('is the one the crew reads its positions in, on both screens and nowhere else', () => {
    useCoordFormat.setState({ format: 'ddm' })
    put([lkp(29.5, -94.8, NOW - H, NOW - H), conditions(NOW - H, { current_toward_deg: 0, current_kts: 0, wind_from_deg: 0, wind_kts: 0 })])
    // By hand: 0.5 degrees is 30 minutes, 0.8 is 48.
    const ddm = "29° 30.000' N  94° 48.000' W".replaceAll("'", '&#x27;')
    for (const screen of [datumScreen(), patternScreen()]) {
      expect(screen).toContain(ddm)
      expect(screen).not.toMatch(/29\.50|94\.80|29° 30&#x27; 0/)
    }
    useCoordFormat.setState({ format: 'dms' })
    expect(datumScreen()).toContain('29° 30&#x27; 0.0&quot; N  94° 48&#x27; 0.0&quot; W')
  })
})

describe('time in the water', () => {
  it('starts the drift on both screens, so both show the same datum', () => {
    // Last position 4 h ago, went in 1 h ago; 2 kn toward 090.
    // By hand: one hour of drift is 2 NM east, not 8.
    const L = { lat: 29.5, lon: -94.8 }
    put([
      lkp(L.lat, L.lon, NOW - 4 * H, NOW - 3 * H, { time_in_water: iso(NOW - H) }),
      conditions(NOW - 4 * H, { current_toward_deg: 90, current_kts: 2 }),
    ])
    const datum = projectPosition(L.lat, L.lon, 90, 2)
    expect(datumScreen()).toContain(at(datum).split(',')[0])
    const lon = /Datum [\d.-]+, (-?[\d.]+)/.exec(patternScreen())?.[1]
    expect(Number(lon)).toBeCloseTo(datum.lon, 2)
  })
})

describe('a corrected last known position keeps the time in the water', () => {
  const L = { lat: 29.5, lon: -94.8 }
  // 55 °F: up to 6 hours in the table.
  const warm = conditions(NOW - 5 * MIN, { water_temp_c: 12.7778 }, { incident_id: 'inc' })

  it('corrected to an earlier time: the survival clock goes back with it', () => {
    // The first try said 1 h ago and became the incident's time. It was 3 h.
    put(
      [
        lkp(L.lat, L.lon, NOW - H, NOW - 50 * MIN, {}, { incident_id: 'inc' }),
        lkp(L.lat, L.lon, NOW - 3 * H, NOW - 10 * MIN, {}, { incident_id: 'inc' }),
        warm,
      ],
      incident({ incident_time: iso(NOW - H) }),
    )
    // In a life jacket: only then is there a time to count down.
    useSearchPlan.getState().setJacket('inc', 'yes')
    expect(html(SurvivalBanner as never)).toContain('up to 3 h left')
    expect(patternScreen()).toContain('Up to 3 h left')
  })
  it('says when they went in, whoever said it, so it is seen and can be put right', () => {
    const wentIn = new Date(NOW - 2 * H).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })
    put([], incident({ lkp_lat: L.lat, lkp_lng: L.lon, lkp_time: iso(NOW - H), incident_time: iso(NOW - 2 * H) }))
    expect(datumScreen()).toContain(`In the water since ${wentIn}`)
    put([lkp(L.lat, L.lon, NOW - H, NOW - H, {}, { incident_id: 'inc' })], incident({ incident_time: iso(NOW - 2 * H) }))
    expect(datumScreen()).toContain(`In the water since ${wentIn}`)
  })
  it('the form for the first position starts from what the incident says', () => {
    const at = new Date(NOW - 2 * H)
    const p2 = (v: number) => String(v).padStart(2, '0')
    const local = `${at.getFullYear()}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}T${p2(at.getHours())}:${p2(at.getMinutes())}`
    put([], incident({ incident_time: iso(NOW - 2 * H) }))
    expect(datumScreen()).toMatch(new RegExp(`aria-label="Time the victim entered the water"[^>]*value="${local}"`))
  })
})

describe('the incident\'s own last known position', () => {
  const W = { lat: 29.55, lon: -94.75 }
  const BOAT = { lat: 29.1, lon: -94.1 }
  beforeEach(() =>
    useTracker.setState({ fix: { ...BOAT, accuracy: 5, heading: null, speed: null, altitude: null, timestamp: NOW } } as never),
  )

  it('typed in the wizard: both screens plan around it, never around the boat', () => {
    put([], incident({ lkp_lat: W.lat, lkp_lng: W.lon, lkp_time: iso(NOW - H), lkp_source: 'gps_device' }))
    expect(datumScreen()).toContain(at(W))
    expect(patternScreen()).toContain(at(W))
    expect(patternScreen()).not.toContain(at(BOAT))
    expect(html(SearchSteps as never, { current: 'datum' })).toMatch(/Datum<\/span><span class="sr-only">\(done\)/)
  })

  it('set by command on a search this crew joined: it is used, and it says whose it is', () => {
    put([], incident({ created_by: 'command', lkp_lat: W.lat, lkp_lng: W.lon, lkp_time: iso(NOW - H) }))
    expect(patternScreen()).toContain(at(W))
    expect(datumScreen()).toContain('Command LKP')
  })

  it('drifts what the life jacket answers say, and says it when nobody has', () => {
    const Drifting = () => {
      const { lkp: l } = useSearchPicture()
      return createElement('p', null, `${l?.objectKey} ${l?.objectAssumed}`)
    }
    const drifting = (has_life_jacket: boolean | null, life_jacket_type: string | null) => {
      put([], incident({ lkp_lat: W.lat, lkp_lng: W.lon, lkp_time: iso(NOW - H) }))
      useVictims.setState({ people: { inc: [{ id: 'v', incident_id: 'inc', created_at: iso(NOW), has_life_jacket, life_jacket_type, status: 'missing' }] } } as never)
      return html(Drifting as never)
    }
    expect(drifting(false, 'none')).toContain('person_in_water false')
    expect(drifting(true, 'type_i')).toContain('person_sitting false')
    expect(drifting(true, 'type_iii')).toContain('person_with_pfd false')
    expect(drifting(null, null)).toContain('person_in_water true')
  })
})

describe('wind and current', () => {
  const L = { lat: 29.5, lon: -94.8 }

  it('a current read off a drift marker does not wipe the wind or the water temperature', () => {
    put([
      lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H),
      conditions(NOW - 10 * MIN, { current_toward_deg: 90, current_kts: 1 }),
      conditions(NOW - 2 * H, { wind_from_deg: 270, wind_kts: 10, current_toward_deg: 90, current_kts: 1, water_temp_c: 20 }),
    ])
    // Person in water, 10 kn: leeway 0.96 % of 10 kn = 0.096 kn.
    expect(datumScreen()).toContain('leeway 0.10 kn')
    expect(patternScreen()).toMatch(/The cold alone.*2 h to 40 h/)
  })

  it('hours adrift with nothing recorded: the drift is said to be missing, not a tight circle', () => {
    put([lkp(L.lat, L.lon, NOW - 6 * H, NOW - 6 * H)])
    for (const screen of [datumScreen(), patternScreen()]) {
      expect(screen).toContain('Drift not included')
      expect(screen).not.toContain('Datum is tight')
    }
    expect(datumScreen()).not.toMatch(/0\.16/)
  })
})

describe('two sides too far apart for one search', () => {
  it('the worksheet sends the crew to a side, never to the middle between them', () => {
    // 10 kn from the north and 0.096 kn of current straight against its push, for
    // 10 h. By hand: no way made north or south, 0.54 NM to the east and to the
    // west. Going downwind, south, the left hand is east.
    const L = { lat: 29.5, lon: -94.8 }
    put([
      lkp(L.lat, L.lon, NOW - 10 * H, NOW - 10 * H),
      conditions(NOW - 10 * H, { wind_from_deg: 0, wind_kts: 10, current_toward_deg: 0, current_kts: 0.096 }),
    ])
    const screen = datumScreen()
    const dLon = 0.54 / 60 / Math.cos((L.lat * Math.PI) / 180)
    const shown = [...screen.matchAll(/(Left|Right) side: search around here<\/div><div[^>]*>[\d.-]+, (-[\d.]+)</g)]
    expect(shown.map((m) => m[1])).toEqual(['Left', 'Right'])
    expect(Number(shown[0][2])).toBeCloseTo(L.lon + dLon, 4)
    expect(Number(shown[1][2])).toBeCloseTo(L.lon - dLon, 4)
    expect(screen).toContain('Two places to search')
    expect(screen).not.toContain('Datum: search around here')
    expect(screen.match(/Take me there/g)).toHaveLength(2)
  })
})

describe('a pattern stays where it was laid', () => {
  const L = { lat: 29.5, lon: -94.8 }
  const boat = (lat: number, lon: number) =>
    useTracker.setState({ fix: { lat, lon, accuracy: 5, heading: null, speed: null, altitude: null, timestamp: NOW } } as never)
  const steer = (lat: number, lon: number) => {
    const at = { lat, lon }
    useSearchPlan.getState().start(null, { plan: expandingSquare(at, 0.4, 8, 0), centre: at, centreLabel: 'the datum', covers: '' })
  }

  it('with no last known position it asks, and never goes around the boat by itself', () => {
    boat(29.1, -94.1)
    expect(patternScreen()).toContain('Use my position')
    expect(patternScreen()).not.toContain('Steer the pattern')
    // Pressed once; then the boat goes on.
    useSearchPlan.getState().setOwnCentre(null, { lat: 29.1, lon: -94.1, atMs: NOW, accuracyM: 5 })
    boat(29.3, -94.3)
    expect(patternScreen()).toContain('your position at')
    expect(patternScreen()).toContain(at({ lat: 29.1, lon: -94.1 }))
    expect(patternScreen()).not.toContain(at({ lat: 29.3, lon: -94.3 }))
    // How far out is the crew's to say: nothing gives it.
    expect(patternScreen()).toContain('How far out to search')
    expect(patternScreen()).not.toContain('Steer the pattern')
    useSearchPlan.getState().setPattern(null, { radius: '0.5' })
    expect(patternScreen()).toContain('Steer the pattern')
  })

  it('while the datum drifts on: the point is kept, and the crew is asked', () => {
    put([
      lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H),
      conditions(NOW - 2 * H, { current_toward_deg: 90, current_kts: 1 }),
    ])
    // Laid on the datum of an hour ago, 1 NM east of the LKP. It is 2 NM now.
    const then = projectPosition(L.lat, L.lon, 90, 1)
    steer(then.lat, then.lon)
    useSearchPlan.getState().setTarget(3)
    boat(29.51, -94.79)
    const screen = patternScreen()
    expect(screen).toContain('Point 3 of 8')
    expect(screen).toMatch(/The datum is now 1.00 NM from the middle of this pattern/)
    expect(screen).toContain('Lay it again')
    // The map draws the pattern being steered, 9 points, not the one it would lay now.
    expect(screen.match(/<path d="(M[^"]*)" fill="none" class="stroke-amber-300"/)![1].match(/[ML]/g)).toHaveLength(9)
    // The steering card comes first, the form is folded away under it.
    expect(screen.indexOf('Point 3 of 8')).toBeLessThan(screen.indexOf('Plan another pattern'))
    // Kept: not asked again until it has moved on.
    useSearchPlan.getState().keep(projectPosition(L.lat, L.lon, 90, 2))
    expect(patternScreen()).not.toContain('Lay it again')
  })

  it('says on every other screen that a pattern is being steered', () => {
    steer(L.lat, L.lon)
    useSection.setState({ tab: 'clues' } as never)
    expect(html(PatternSteerBanner as never)).toContain('Start point')
    useSection.setState({ tab: 'search' } as never)
    expect(html(PatternSteerBanner as never)).toBe('')
  })

  it('says when the GPS is lost, on the card and on the other screens', () => {
    steer(L.lat, L.lon)
    const fixAge = (s: number) =>
      useTracker.setState({ fix: { lat: 29.49, lon: -94.8, accuracy: 5, heading: null, speed: 8, altitude: null, timestamp: Date.now() - s * 1000 } } as never)
    fixAge(1)
    expect(patternScreen()).not.toContain('GPS signal lost')
    fixAge(60)
    expect(patternScreen()).toMatch(/GPS signal lost, last position 6\d s ago. These numbers are not live/)
    useSection.setState({ tab: 'clues' } as never)
    expect(html(PatternSteerBanner as never)).toMatch(/GPS signal lost/)
    expect(html(PatternSteerBanner as never)).not.toMatch(/°T/)
    useSection.setState({ tab: 'search' } as never)
  })
})

describe('what the pattern covers', () => {
  const L = { lat: 29.5, lon: -94.8 }
  it('forty legs in a wide area: how much they reach, and what would cover it', () => {
    // 1 kn for 15 h: 4.5 NM of drift error, so about 9.9 NM across.
    put([lkp(L.lat, L.lon, NOW - 15 * H, NOW - 15 * H), conditions(NOW - 15 * H, { current_toward_deg: 90, current_kts: 1 })])
    useSearchPlan.getState().setPattern(null, { code: 'PS', spacing: '0.05', hours: '10', speed: '20' })
    const screen = patternScreen()
    expect(screen).toMatch(/Covers 2.00 NM of 9.9\d NM across/)
    expect(screen).toMatch(/Covers 2\d % of the area/)
    expect(screen).toContain('cover the whole area in')
    expect(screen).not.toContain('Covers the whole area')
  })
  it('a plan longer than the crew has is said to be', () => {
    put([lkp(L.lat, L.lon, NOW - 3 * H, NOW - 3 * H), conditions(NOW - 3 * H, { current_toward_deg: 90, current_kts: 1 })])
    useSearchPlan.getState().setPattern(null, { code: 'PS', spacing: '0.05', speed: '6' })
    // Nobody said how long they have: 2 hours is the usual, and is said to be.
    expect(patternScreen()).toMatch(/This takes \d+ h \d+ min. A boat usually searches for about 2 hours/)
    useSearchPlan.getState().setPattern(null, { hours: '2' })
    expect(patternScreen()).toMatch(/This takes \d+ h \d+ min. You have 2 h 0 min/)
  })
})

describe('one survival clock', () => {
  const L = { lat: 29.5, lon: -94.8 }
  // 55 °F: 1 to 6 hours in the table. Two hours in: up to 4 h left.
  const warm = (row: Partial<SarRecord> = {}) => [
    lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H, {}, row),
    conditions(NOW - H, { water_temp_c: 12.7778 }, row),
  ]
  const strip = () => html(SurvivalBanner as never)

  it('the strip and the card say the same, whatever was opened before', () => {
    put(warm({ incident_id: 'inc' }), incident())
    // Nobody has said: no countdown, and red. 60 minutes to exhaustion, times 0.55, is over after two hours.
    const unsaid = 'Life jacket not known: without one they may be too tired to stay up by now and can drown at any moment'
    for (const shown of [strip(), patternScreen()]) {
      expect(shown).toContain(unsaid)
      expect(shown).not.toMatch(/\d (h|min) left/)
    }
    expect(strip()).toContain('bg-red-950')
    useSearchPlan.getState().setJacket('inc', 'yes')
    expect(strip()).toContain('up to 4 h left')
    expect(strip()).toMatch(/>life jacket</)
    expect(patternScreen()).toContain('Up to 4 h left')
    useVictims.setState({ people: { inc: [{ id: 'v', incident_id: 'inc', created_at: iso(NOW), has_life_jacket: false, life_jacket_type: 'none', status: 'missing' }] } } as never)
    // Confirmed none: drowning comes first, as at command. It said "up to 4 h
    // left" here, which reads as time to spare. The published 6 h stay, as what
    // the cold alone does.
    const none = 'No life jacket: they may be too tired to stay up by now and can drown at any moment'
    for (const shown of [strip(), patternScreen()]) {
      expect(shown).toContain(none)
      expect(shown).not.toMatch(/\d (h|min) left/)
    }
    expect(strip()).toContain('bg-red-950')
    expect(patternScreen()).toMatch(/The cold alone.*30 min to 6 h/)
  })

  it('counts an immersion suit as command does, and says so on the card', () => {
    put(warm({ incident_id: 'inc' }), incident())
    const ana = (clothing_type: string) =>
      useVictims.setState({ people: { inc: [{ id: 'v', incident_id: 'inc', created_at: iso(NOW), clothing_type, has_life_jacket: true, status: 'missing' }] } } as never)
    ana('light')
    expect(strip()).toContain('up to 4 h left')
    expect(patternScreen()).not.toContain('one is counted here')
    ana('immersion_suit')
    // Three times 6 h, two of them gone.
    expect(strip()).toContain('up to 16 h left')
    expect(patternScreen()).toContain('one is counted here: three times the table')
  })

  it('an answer given on the card reaches the strip', () => {
    put(warm())
    useSearchPlan.getState().setJacket(null, 'no')
    expect(strip()).toContain('No life jacket: they may be too tired to stay up by now')
    expect(patternScreen()).toContain('30 min to 6 h')
  })

  it('without a water temperature of their own it runs on command\'s, and says so', () => {
    const inc = incident({ lkp_lat: 29, lkp_lng: -94, incident_time: iso(NOW - 2 * H) })
    const hours = (h: number, over: object) => useCommandConditions.setState({
      byIncident: { inc: [{ valid_time: iso(NOW - h * H), source_name: 'buoy', is_manual_override: false, ...over }] as never },
    })
    put([], inc)
    expect(strip()).toBe('')
    hours(1.5, { water_temp_f: 60, wind_speed_kts: 12, wind_direction: 225 })
    expect(strip()).toContain('Water 60 °F (command)')
    expect(html(SurvivalCard as never)).toMatch(/from command, hour of .*Your own reading takes its place/)
    expect(datumScreen()).toMatch(/Conditions from command.*from SW \(225°\)/)
    // Not mixed into the crew's own datum.
    expect(datumScreen()).not.toMatch(/In use now, until you record a newer one/)
    put([conditions(NOW - H, { water_temp_c: 25 }, { incident_id: 'inc' })], inc)
    expect(strip()).toContain('Water 77 °F,')
    put([], inc)
    hours(14, { water_temp_f: 60 })
    expect(strip()).toBe('')
    useCommandConditions.setState({ byIncident: {} })
  })

  it('says what the drift areas from command are, and when they no longer hold', () => {
    const clockOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    const publish = (over: object) => useCommandDrift.setState({ byIncident: { inc: {
      run_id: 'r', run_at: iso(NOW - H), lkp: { lat: 29, lng: -94, time: iso(NOW - 2 * H) },
      hours: [{ at: iso(NOW), areas: [{ pct: 50, ring: [[-94, 29], [-93.9, 29], [-93.9, 29.1]] }] }], ...over,
    } } })
    put([], incident({ lkp_lat: 29, lkp_lng: -94, lkp_time: iso(NOW - 2 * H) }))
    // Never asked is not the same as asked, and command has none.
    expect(datumScreen()).not.toContain('Command has sent none')
    expect(datumScreen()).toMatch(/Drift areas from command.{0,80}Not read from command yet/)
    useCommandDrift.setState({ byIncident: { inc: null } })
    expect(datumScreen()).toContain('Command has sent none for this search')
    publish({})
    expect(datumScreen()).toContain(`On the map for ${clockOf(NOW)}: the 50% area holds 50 of every 100`)
    expect(datumScreen()).not.toContain('Out of date')
    useSearchAreas.setState({ lkpByIncident: { inc: { lat: 29.2, lon: -94, time: iso(NOW - 2 * H), source: null } } })
    expect(datumScreen()).toContain('Out of date: the last known position has been changed')
    publish({ hours: [{ at: iso(NOW - 9 * H), areas: [{ pct: 50, ring: [[-94, 29], [-93.9, 29], [-93.9, 29.1]] }] }] })
    expect(datumScreen()).toContain('not now. Nothing is drawn.')
    useCommandDrift.setState({ byIncident: {} })
  })

  it('the areas command sent from its drift run are named, never "none"', () => {
    put([], incident({ lkp_lat: 29, lkp_lng: -94, lkp_time: iso(NOW - 2 * H) }))
    useCommandDrift.setState({ byIncident: { inc: null } })
    useSearchAreas.setState({ byIncident: { inc: [{ id: 'a', incident_id: 'inc', source: 'search_first', area_type: 'primary', status: 'pending', name: 'Search first (50 % of the run), 31 Dec 21:32 UTC', deleted_at: null }] } } as never)
    expect(datumScreen()).toContain('Command has sent you where to search first, worked out for 31 Dec 21:32 UTC.')
    expect(datumScreen()).not.toContain('sent none')
    useSearchAreas.setState({ byIncident: {} })
    useCommandDrift.setState({ byIncident: {} })
  })

  it('without a water temperature the box to type it stays, with its own Save', () => {
    put([lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H)])
    expect(strip()).toBe('')
    expect(patternScreen()).toMatch(/aria-label="Water temperature"[^>]*>.*?Save/)
    expect(patternScreen()).toContain('Needs the water temperature')
  })

  it('a mistyped water temperature can be typed again right there', () => {
    put(warm())
    expect(patternScreen()).toMatch(/placeholder="New water temperature[^>]*>.*?Save/)
  })

  it('a position recorded since the clock last ticked counts from now, not half a minute later', () => {
    // The strip's clock ticks every 30 seconds; the record is newer than it.
    put([lkp(L.lat, L.lon, NOW + 25_000, NOW + 25_000), conditions(NOW, { water_temp_c: 12.7778 })])
    useSearchPlan.getState().setJacket(null, 'yes')
    expect(strip()).toContain('up to 6 h left')
    expect(patternScreen()).toContain('Up to 6 h left')
    // Hours ahead is a wrong time, and still counts nothing.
    put([lkp(L.lat, L.lon, NOW + 3 * H, NOW), conditions(NOW, { water_temp_c: 12.7778 })])
    expect(strip()).toBe('')
  })

  it('75 °F water is "3 h or more", not a countdown from 72 hours', () => {
    put([lkp(L.lat, L.lon, NOW - 4 * H, NOW - 4 * H), conditions(NOW - H, { water_temp_c: 23.8889 })])
    useSearchPlan.getState().setJacket(null, 'yes')
    expect(strip()).toContain('Survival: the table gives no end. Some die sooner')
    expect(patternScreen()).toContain('3 h or more')
    expect(patternScreen()).toContain('2 h to 12 h')
    expect(patternScreen()).toMatch(/searching for longer than 24 hours should be considered \(IMO MSC.1\/Circ.1594\)/)
  })

  it('says "from going in" beside a time, and beside nothing else', () => {
    // 86 °F: no time to tire in the table, and no limit by the cold.
    put([lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H), conditions(NOW - H, { water_temp_c: 30 })])
    useSearchPlan.getState().setJacket(null, 'yes')
    const card = html(SurvivalCard as never)
    expect(card).toContain('When they tire')
    expect(card).toContain('not set by the cold')
    expect(card).not.toContain('from going in')
    put(warm())
    expect(html(SurvivalCard as never)).toContain('from going in')
  })

  it('names its table, says what the times rest on, and past the table says to keep searching', () => {
    put(warm())
    const card = patternScreen()
    expect(card).toContain('How hypothermia affects most adults')
    expect(card).toContain('General guidance for most adults, never a reason to stop')
    expect(card).toContain('These times hold only while they are awake and their face is out of the water')
    expect(card).toContain('Exhausted or unconscious')
    expect(card).not.toContain('Can help themselves')
    // 55 °F is over 12 °C: nothing is said about hands and arms. 50 °F is not.
    expect(card).not.toContain('arms and hands can fail')
    put([lkp(L.lat, L.lon, NOW - 2 * H, NOW - 2 * H), conditions(NOW - H, { water_temp_c: 10 })])
    expect(patternScreen()).toContain('arms and hands can fail in 10 to 20 minutes')
    put([lkp(L.lat, L.lon, NOW - 9 * H, NOW - 9 * H), conditions(NOW - H, { water_temp_c: 12.7778 })])
    expect(strip()).toContain('Past the published table. People have lived longer: keep searching')
    expect(patternScreen()).toContain('Its end is not the end of a search')
  })
})

describe('the survival clock where something is not known, or nobody is in the water', () => {
  const L = { lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: iso(NOW - 2 * H) }
  const strip = () => html(SurvivalBanner as never)
  const card = () => html(SurvivalCard as never)
  const here = (...rows: object[]) =>
    useVictims.setState({ people: { inc: rows.map((r, i) => ({ id: `v${i}`, incident_id: 'inc', created_at: iso(NOW + i), status: 'missing', ...r })) } } as never)
  const none = { has_life_jacket: false, life_jacket_type: 'none' }

  it('something found floating: when it was found is not when somebody went in', () => {
    const temp = conditions(NOW - H, { water_temp_c: 15 }, { incident_id: 'inc' })
    const found = { ...L, incident_type: 'found_watercraft', more: { details: { piwPossibility: true } } }
    put([temp], incident(found as never))
    here(none)
    expect(strip()).toContain('Unknown: the time they went in is not entered')
    expect(card()).toContain('The time it was found does not say.')
    expect(card()).not.toMatch(/Counted from when they were last seen|up to \d/)
    // Somebody who says when they went in starts the clock.
    put([temp], incident({ ...found, incident_time: iso(NOW - 3 * H) } as never))
    expect(card()).toMatch(/In the water 3 h/)
  })

  it('no water temperature: no time, and the danger somebody has told us about is still there, in red', () => {
    put([], incident(L))
    here(none)
    for (const shown of [strip(), card()]) {
      expect(shown).toContain('No life jacket: they can drown as soon as they tire. Unknown: no water temperature')
      expect(shown).toMatch(/bg-red-/)
    }
    expect(card()).toContain('Needs the water temperature')
    here({ ...none, consciousness: 'unconscious' })
    expect(strip()).toContain('Can drown in minutes: search and resuscitate at once')
    expect(card()).toContain('Something else may be holding them up')
    // Nobody has said: no strip full of dashes, and the card says what that means.
    here({ has_life_jacket: null })
    expect(strip()).toBe('')
    expect(card()).toContain('Life jacket not known: for drowning they count as without one, until somebody says')
    here({ has_life_jacket: true })
    expect(strip()).toBe('')
    expect(card()).not.toContain('Life jacket not known')
  })

  it('two people: every piece on the strip stands apart, so a line can break between them', () => {
    put([conditions(NOW - H, { water_temp_c: 12.7778 }, { incident_id: 'inc' })], incident({ ...L, lkp_time: iso(NOW - 8 * H) }))
    here({ name: 'Ana', has_life_jacket: true }, { name: 'Ben', has_life_jacket: true, clothing_type: 'immersion_suit' })
    expect(strip().replace(/<[^>]+>/g, '')).toMatch(
      /^Past the published table\. People have lived longer: keep searching For Ana 1 other: up to 10 h left Risk of drowning: very high Water 55 °F, 8 h in life jacket$/,
    )
  })

  it('a search for a boat counts nothing until somebody says there may be a person in the water', () => {
    const water = conditions(NOW - H, { water_temp_c: 12.7778 }, { incident_id: 'inc' })
    const boat = (details?: object) => put([water], incident({ ...L, incident_type: 'missing_vessel', ...(details ? { more: { details } } : {}) }))
    for (const details of [undefined, {}, { piwPossibility: false }]) {
      boat(details)
      expect(strip()).toBe('')
      expect(card()).toContain('No survival time is counted: nobody has said that somebody is in the water')
    }
    boat({ piwPossibility: true })
    expect(strip()).toContain('Life jacket not known: without one they may be too tired')
    // A kayaker or a swimmer is a person.
    put([water], incident({ ...L, incident_type: 'kayak' }))
    expect(strip()).toContain('Life jacket not known')
  })

  it('everybody on the list picked up, and more were reported: the clock runs on for them', () => {
    const water = conditions(NOW - H, { water_temp_c: 12.7778 }, { incident_id: 'inc' })
    put([water], incident(L))
    here({ has_life_jacket: true, status: 'rescued' })
    expect(strip()).toBe('')
    expect(card()).toContain('Everybody on the list is picked up, so no survival time is counted. If somebody else is missing, add them')
    put([water], incident({ ...L, more: { details: { peopleCount: 3 } } }))
    expect(strip()).toContain('Life jacket not known')
    expect(strip()).toContain('For somebody not on the list')
    // An answer about a life jacket would belong to nobody: the person has to be added first.
    expect(card()).toContain('Add the person who is missing')
    expect(card()).not.toContain('Life jacket worn?')
  })

  it('more were reported than the list has: theirs is the shortest time, and no jacket answer is asked that belongs to nobody', () => {
    put([conditions(NOW - H, { water_temp_c: 12.7778 }, { incident_id: 'inc' })], incident({ ...L, more: { details: { peopleCount: 3 } } }))
    here({ has_life_jacket: true })
    expect(strip()).toContain('Life jacket not known')
    expect(strip()).toContain('For 2 people not on the list')
    expect(card()).toContain('Add the people who are missing')
    expect(card()).not.toContain('Life jacket worn?')
  })
})

describe('what the drift needs and the incident does not say', () => {
  const said = (...rows: object[]) => {
    put([], incident({ lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: iso(NOW - H), lkp_source: 'gps_device' }))
    useVictims.setState({ people: { inc: rows.map((r, i) => ({ id: `v${i}`, incident_id: 'inc', created_at: iso(NOW + i), status: 'missing', ...r })) } } as never)
    return datumScreen()
  }
  it.each([
    ['worn, and of what kind is not said', [{ has_life_jacket: true }], 'The incident does not say what kind of life jacket they wear or how good'],
    ['nobody asked', [{ has_life_jacket: null }], 'The incident does not say whether they wear a life jacket or how good'],
    ['nobody on the list', [], 'The incident does not say whether they wear a life jacket or how good'],
    ['said for one of two', [{ has_life_jacket: true, life_jacket_type: 'type_iii' }, { has_life_jacket: null }], 'The incident does not say for everybody whether they wear a life jacket or how good'],
    ['two who differ', [{ has_life_jacket: true, life_jacket_type: 'type_iii' }, { has_life_jacket: false, life_jacket_type: 'none' }], 'They do not all wear the same life jacket, so they do not drift the same. The incident does not say how good'],
    ['a kind the drift table does not have', [{ has_life_jacket: true, life_jacket_type: 'inflatable' }], 'The drift table has no figures for an inflatable life jacket. The incident does not say how good'],
  ])('a person in the water, %s', (_what, rows, words) => {
    const page = said(...rows)
    expect(page).toContain(words)
    expect(page).not.toContain('what to look for')
    expect(page).toContain('Search object (assumed)')
  })
  it('a boat of a kind nobody has said: that is what to look for', () => {
    put([], incident({ incident_type: 'missing_vessel', lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: iso(NOW - H) }))
    expect(datumScreen()).toContain('The incident does not say what to look for or how good')
  })
  it('all of it said: nothing is assumed about what drifts', () => {
    expect(said({ has_life_jacket: true, life_jacket_type: 'type_iii' })).toContain('The incident does not say how good this position is')
    expect(said({ has_life_jacket: false, life_jacket_type: 'none' })).not.toContain('Search object (assumed)')
  })
})

describe('the people on the incident screen', () => {
  it('each has a Found button, and one already found says when and where', () => {
    put([], incident())
    const one = (id: string, name: string, over: object = {}) => ({ id, incident_id: 'inc', created_at: `2026-12-28T10:00:0${id}Z`, name, status: 'missing', ...over })
    useVictims.setState({
      people: {
        inc: [
          one('1', 'Ana'),
          one('2', 'Ben', { status: 'rescued', located_at: '2026-12-28T12:00:00Z', located_lat: 29.3127, located_lng: -94.7852 }),
          one('3', 'Cho', { status: 'located' }),
        ],
      },
    })
    const page = html(DatumTab as never, { section: 'incident' })
    expect(page).toContain('aria-label="Found: Ana"')
    expect(page).toContain('aria-label="Change: Ben"')
    expect(page).toMatch(/Picked up alive, [^<]*, at [^<]*94/)
    expect(page).toContain('Seen, not picked up yet, time not known, position not known')
  })
})
