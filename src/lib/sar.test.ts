import { describe, it, expect } from 'vitest'
import {
  SEARCH_OBJECT_TYPES,
  searchObjectType,
  crosswindKts,
  leewayKts,
  projectPosition,
  observedDrift,
  computeDatum,
  computeDatumFromHistory,
  datumReport,
  LKP_ERROR_NM,
  NAV_ERROR_NM,
  type DatumInput,
  driftStartsAt,
  lastMarkerPoint,
  driftLegIsMeaningful,
  describeDriftLeg,
  MAX_PLAUSIBLE_DRIFT_KTS,
  DRIFT_SAMPLE_SECONDS,
  observationPosition,
} from './sar'
import { haversineNM, bearingDeg } from './geo'

const H = 3_600_000

const baseInput = (over: Partial<DatumInput> = {}): DatumInput => ({
  lkp: { lat: 29.5, lon: -94.8, time: 0 },
  at: 3 * H,
  objectType: searchObjectType('person_in_water'),
  windFromDeg: null,
  windKts: null,
  currentTowardDeg: null,
  currentKts: null,
  lkpErrorNM: LKP_ERROR_NM.gps,
  ...over,
})

describe('search object types', () => {
  it('keys are unique and snake_case (the RescueGPS leeway_type convention)', () => {
    const keys = SEARCH_OBJECT_TYPES.map((t) => t.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const k of keys) expect(k).toMatch(/^[a-z0-9_]+$/)
  })

  it('falls back to person in water for an unknown key', () => {
    expect(searchObjectType('flying_carpet').key).toBe('person_in_water')
  })

  it('resolves the pre-canonical NavMate keys to Allen & Plourde codes', () => {
    // Records saved before the ontology alignment carry these.
    expect(searchObjectType('kayak').key).toBe('kayak_sea')
    expect(searchObjectType('life_raft_4_person').key).toBe('life_raft_shallow')
    expect(searchObjectType('medium_vessel').key).toBe('powerboat_cabin')
    expect(searchObjectType('wood_debris').key).toBe('wooden_plank')
  })

  it('leeway follows slope × wind + offset, zero for calm or missing wind', () => {
    // person_in_water: 0.96 % of 10 kn = 0.096 kn (Allen & Plourde 1999, state not known).
    const piw = searchObjectType('person_in_water')
    expect(leewayKts(10, piw)).toBeCloseTo(0.096, 5)
    expect(leewayKts(0, piw)).toBe(0)
    expect(leewayKts(Number.NaN, piw)).toBe(0)
    // An offset against the wind never pushes an object upwind: 3.52 % of 1 kn less a sixth of 2.5 cm/s.
    expect(leewayKts(1, searchObjectType('life_raft_deep'))).toBeCloseTo(0.027, 3)
  })

  it('in a light wind the fixed part of the push counts in proportion, as at command', () => {
    // RescueGPS frontend/api-lib/leewayObjects.js (leewayOffsetShare): under 6 kn. At 1, 2 and 4 kn:
    const at = (key: string) => [1, 2, 4].map((w) => Number(leewayKts(w, searchObjectType(key)).toFixed(3)))
    expect(at('kayak_sea')).toEqual([0.048, 0.095, 0.191])
    expect(at('cooler_small')).toEqual([0.056, 0.113, 0.226])
    expect(at('skiff_v_hull')).toEqual([0.042, 0.083, 0.166])
    expect(at('person_sitting')).toEqual([0.003, 0.006, 0.012])
    // From 6 kn on the table counts in full.
    expect(leewayKts(6, searchObjectType('kayak_sea'))).toBeCloseTo(0.0696 + 11.12 / 51.444, 3)
  })

  it('has the rows RescueGPS drifts the same objects by', () => {
    // RescueGPS frontend/api-lib/leewayObjects.js: % of the wind, cm/s, and the
    // larger of the two crosswind slopes, for a wind of 20 kn.
    const kt = (key: string) => {
      const t = searchObjectType(key)
      return [leewayKts(20, t), crosswindKts(20, t)].map((v) => Number(v.toFixed(3)))
    }
    expect(Object.fromEntries(SEARCH_OBJECT_TYPES.map((t) => [t.key, kt(t.key)]))).toEqual({
      person_in_water: [0.192, 0.108], person_with_pfd: [0.096, 0.03], person_sitting: [0.243, 0.026], person_scuba: [0.126, 0.062],
      life_raft_no_ballast_canopy_light: [0.678, 0.298], life_raft_shallow: [0.536, 0.22], life_raft_deep: [0.655, 0.124],
      skiff_v_hull: [0.651, 0.124], powerboat_cabin: [1.308, 0.438], sailboat_monohull: [0.9, 0.99],
      kayak_sea: [0.448, 0.082], canoe: [0.448, 0.082], surfboard: [0.386, 0.102], standup_paddleboard: [0.386, 0.102],
      wooden_plank: [0.394, 0.072], cooler_small: [0.439, 0.372],
    })
  })
})

describe('projectPosition', () => {
  it('lands the projected distance and bearing away', () => {
    const p = projectPosition(29.5, -94.8, 45, 10)
    expect(haversineNM(29.5, -94.8, p.lat, p.lon)).toBeCloseTo(10, 2)
    expect(bearingDeg(29.5, -94.8, p.lat, p.lon)).toBeCloseTo(45, 0)
  })

  it('going east then west returns close to home', () => {
    // Great-circle legs, not rhumb lines, so the return is not exact — but
    // over the distances a datum worksheet handles it must be within metres.
    const out = projectPosition(29.5, -94.8, 90, 5)
    const back = projectPosition(out.lat, out.lon, 270, 5)
    expect(haversineNM(29.5, -94.8, back.lat, back.lon)).toBeLessThan(0.01)
  })
})

describe('observedDrift', () => {
  it('recovers set and drift from a deploy/retrieve pair', () => {
    const deploy = { lat: 29.5, lon: -94.8, time: 0 }
    const end = projectPosition(29.5, -94.8, 120, 3)
    const obs = observedDrift(deploy, { ...end, time: 2 * H })
    expect(obs).not.toBeNull()
    expect(obs!.distanceNM).toBeCloseTo(3, 2)
    expect(obs!.hours).toBeCloseTo(2, 5)
    expect(obs!.driftKts).toBeCloseTo(1.5, 2)
    expect(obs!.setDeg).toBeCloseTo(120, 0)
  })

  it('refuses a retrieve at or before the deploy time', () => {
    const p = { lat: 29.5, lon: -94.8, time: H }
    expect(observedDrift(p, { lat: 29.6, lon: -94.8, time: H })).toBeNull()
    expect(observedDrift(p, { lat: 29.6, lon: -94.8, time: 0 })).toBeNull()
  })
})

describe('computeDatum', () => {
  it('with nothing but an LKP the datum is the LKP and the radius is the position errors', () => {
    const r = computeDatum(baseInput())
    expect(r.datum.lat).toBeCloseTo(29.5, 6)
    expect(r.datum.lon).toBeCloseTo(-94.8, 6)
    expect(r.driftDistanceNM).toBe(0)
    expect(r.totalErrorNM).toBeCloseTo(
      Math.hypot(LKP_ERROR_NM.gps, NAV_ERROR_NM),
      5,
    )
    expect(r.searchRadiusNM).toBeCloseTo(1.1 * r.totalErrorNM, 5)
  })

  it('current alone carries the datum down-current', () => {
    const r = computeDatum(
      baseInput({ currentTowardDeg: 90, currentKts: 2, at: 3 * H }),
    )
    expect(r.driftDistanceNM).toBeCloseTo(6, 5)
    expect(r.driftBearingDeg).toBeCloseTo(90, 5)
    expect(
      haversineNM(29.5, -94.8, r.datum.lat, r.datum.lon),
    ).toBeCloseTo(6, 2)
    expect(bearingDeg(29.5, -94.8, r.datum.lat, r.datum.lon)).toBeCloseTo(90, 0)
    // Drift error 0.3 × 6 = 1.8 dominates the RSS.
    expect(r.totalErrorNM).toBeCloseTo(Math.hypot(0.1, 0.1, 1.8), 4)
  })

  it('wind alone moves the object downwind at the leeway rate, with crosswind divergence', () => {
    // Northerly wind (FROM 0) pushes the object south (toward 180).
    // person_in_water at 10 kn: downwind 0.096 kn, crosswind 0.054 kn.
    const r = computeDatum(
      baseInput({ windFromDeg: 0, windKts: 10, at: 10 * H }),
    )
    expect(r.leewayKts).toBeCloseTo(0.096, 5)
    expect(r.crosswindLeewayKts).toBeCloseTo(0.054, 5)
    expect(r.driftBearingDeg).toBeCloseTo(180, 5)
    expect(r.driftDistanceNM).toBeCloseTo(0.96, 5)
    // The crosswind component swings the side datums atan(0.054/0.096) ≈ 29°
    // off downwind: left toward ~151°, right toward ~209°.
    const div = (Math.atan2(0.054, 0.096) * 180) / Math.PI
    const leftBrg = bearingDeg(29.5, -94.8, r.datumLeft.lat, r.datumLeft.lon)
    const rightBrg = bearingDeg(29.5, -94.8, r.datumRight.lat, r.datumRight.lon)
    expect(leftBrg).toBeCloseTo(180 - div, 0)
    expect(rightBrg).toBeCloseTo(180 + div, 0)
  })

  it('wind and current add as vectors', () => {
    // Current 1 kt toward 000, wind FROM 270 → leeway toward 090 at 0.096 kt.
    const r = computeDatum(
      baseInput({
        currentTowardDeg: 0,
        currentKts: 1,
        windFromDeg: 270,
        windKts: 10,
        at: 1 * H,
      }),
    )
    expect(r.driftKts).toBeCloseTo(Math.hypot(1, 0.096), 4)
    expect(r.driftBearingDeg).toBeCloseTo(
      (Math.atan2(0.096, 1) * 180) / Math.PI,
      1,
    )
  })

  it('a future LKP time clamps to zero hours instead of drifting backwards', () => {
    const r = computeDatum(
      baseInput({
        lkp: { lat: 29.5, lon: -94.8, time: 10 * H },
        at: 0,
        currentTowardDeg: 90,
        currentKts: 2,
      }),
    )
    expect(r.hoursAdrift).toBe(0)
    expect(r.driftDistanceNM).toBe(0)
  })
})

describe('datumReport', () => {
  it('speaks RescueGPS: lng not lon, and drift-engine parameter names', () => {
    const input = baseInput({
      currentTowardDeg: 90,
      currentKts: 2,
      windFromDeg: 0,
      windKts: 10,
      at: 3 * H,
    })
    const result = computeDatum(input)
    const report = JSON.parse(
      datumReport({
        lkp: {
          lat: input.lkp.lat,
          lon: input.lkp.lon,
          time: input.lkp.time,
          source: 'gps',
          errorNM: LKP_ERROR_NM.gps,
        },
        objectTypeKey: 'person_in_water',
        windFromDeg: 0,
        windKts: 10,
        currentTowardDeg: 90,
        currentKts: 2,
        result,
      }),
    )

    expect(report.format).toBe('rescuegps-navmate/datum-report')
    expect(report.lkp.lng).toBeCloseTo(-94.8, 6)
    expect(report.lkp).not.toHaveProperty('lon')
    expect(report.datum.search_radius_nm).toBeCloseTo(result.searchRadiusNM, 6)
    // The exact parameter object of RescueGPS simulateDrift().
    expect(report.simulate_drift_params).toMatchObject({
      lat: 29.5,
      lng: -94.8,
      wind_speed_kts: 10,
      wind_direction_deg: 0,
      current_speed_kts: 2,
      current_direction_deg: 90,
      leeway_type: 'person_in_water',
    })
    expect(report.simulate_drift_params.duration_hrs).toBeGreaterThanOrEqual(9)
  })
})

describe('what the report says was not recorded', () => {
  const T0 = new Date('2026-09-14T12:00:00Z').getTime()
  const HOUR = 3_600_000
  const report = (wind: { fromDeg: number; kts: number } | null, current: { towardDeg: number; kts: number; includesWind?: boolean } | null) => {
    const result = computeDatumFromHistory({
      lkp: { lat: 29.5, lon: -94.8, time: T0 },
      at: T0 + 2 * HOUR,
      objectType: searchObjectType('person_in_water'),
      lkpErrorNM: 0.1,
      wind: wind ? [{ atMs: T0, ...wind }] : [],
      current: current ? [{ atMs: T0, ...current }] : [],
    })
    // The wind is left out by the worksheet when the current has it in.
    const used = current?.includesWind ? null : wind
    return JSON.parse(
      datumReport({
        lkp: { lat: 29.5, lon: -94.8, time: T0, source: 'gps', errorNM: 0.1 },
        objectTypeKey: 'person_in_water',
        windFromDeg: used?.fromDeg ?? null,
        windKts: used?.kts ?? null,
        currentTowardDeg: current?.towardDeg ?? null,
        currentKts: current?.kts ?? null,
        result,
      }),
    ).simulate_drift_params
  }
  const WIND = { fromDeg: 180, kts: 12 }
  const CURRENT = { towardDeg: 90, kts: 1 }

  it('names each one, and gives it as null, never as a calm', () => {
    expect(report(null, null)).toMatchObject({ wind_speed_kts: null, current_speed_kts: null, missing: ['wind', 'current'] })
    expect(report(WIND, null)).toMatchObject({ wind_speed_kts: 12, current_speed_kts: null, missing: ['current'] })
    expect(report(WIND, CURRENT).missing).toEqual([])
  })

  it('does not call the wind missing when the current was measured with it in', () => {
    expect(report(WIND, { ...CURRENT, includesWind: true })).toMatchObject({
      wind_speed_kts: null,
      wind_in_current: true,
      missing: [],
    })
    expect(report(WIND, CURRENT).wind_in_current).toBe(false)
  })
})

describe('when the drift clock starts', () => {
  const t = (iso: string) => new Date(iso).getTime()

  it('runs from the LKP when the object went in BEFORE it was seen there', () => {
    // Entered at 12:00, a witness saw them at 13:00 further down. The 13:00
    // position already contains the first hour of drift; starting the clock at
    // 12:00 would count it twice, pushing the datum past the object.
    expect(driftStartsAt(t('2026-09-14T13:00:00Z'), t('2026-09-14T12:00:00Z')))
      .toBe(t('2026-09-14T13:00:00Z'))
  })

  it('runs from the water when the object went in AFTER the last position', () => {
    // A vessel's last known position at 12:00; it sank at 13:00. Nothing was
    // drifting in between, so an hour of drift charged to it is an hour of
    // search area invented.
    expect(driftStartsAt(t('2026-09-14T12:00:00Z'), t('2026-09-14T13:00:00Z')))
      .toBe(t('2026-09-14T13:00:00Z'))
  })

  it('is a no-op in the usual case, seen going in', () => {
    const same = t('2026-09-14T12:00:00Z')
    expect(driftStartsAt(same, same)).toBe(same)
  })

  it('falls back to the LKP when no time in water was given', () => {
    const lkp = t('2026-09-14T12:00:00Z')
    expect(driftStartsAt(lkp, null)).toBe(lkp)
    expect(driftStartsAt(lkp, undefined)).toBe(lkp)
    expect(driftStartsAt(lkp, Number.NaN)).toBe(lkp)
  })

  it('changes the datum computeDatum produces, and only in the right direction', () => {
    const base = {
      lkp: { lat: 29.5, lon: -94.8, time: t('2026-09-14T12:00:00Z') },
      at: t('2026-09-14T14:00:00Z'),
      objectType: searchObjectType('person_in_water'),
      windFromDeg: 180,
      windKts: 15,
      currentTowardDeg: 90,
      currentKts: 1,
      lkpErrorNM: 0.1,
    }
    const plain = computeDatum(base)
    // Entered the water an hour AFTER the LKP: one hour of drift, not two.
    const later = computeDatum({ ...base, timeInWater: t('2026-09-14T13:00:00Z') })
    expect(later.hoursAdrift).toBeCloseTo(1, 6)
    expect(plain.hoursAdrift).toBeCloseTo(2, 6)
    expect(later.driftDistanceNM).toBeLessThan(plain.driftDistanceNM)
    // A smaller drift is also a smaller uncertainty, so the first search
    // radius tightens with it rather than staying at the inflated value.
    expect(later.searchRadiusNM).toBeLessThan(plain.searchRadiusNM)

    // Entered BEFORE the LKP: the LKP is the newer fact, nothing changes.
    const earlier = computeDatum({ ...base, timeInWater: t('2026-09-14T09:00:00Z') })
    expect(earlier.hoursAdrift).toBeCloseTo(plain.hoursAdrift, 6)
    expect(earlier.datum).toEqual(plain.datum)
  })
})

describe('repeated drift readings off a marker in the water', () => {
  const deploy = { lat: 29.5, lon: -94.8, time: '2026-09-14T12:00:00.000Z' }

  it('runs the next leg from the deploy point until a reading exists', () => {
    expect(lastMarkerPoint({ deploy })).toEqual({
      lat: 29.5,
      lon: -94.8,
      time: new Date(deploy.time).getTime(),
    })
  })

  it('runs each later leg from the reading before it, not from deploy', () => {
    // This is what makes a sample "the drift right now". Measuring every leg
    // from deploy would average the tide across the whole soak, and a tide
    // that has turned would be buried rather than shown.
    const samples = [
      { lat: 29.51, lon: -94.79, time: '2026-09-14T12:05:00.000Z' },
      { lat: 29.52, lon: -94.78, time: '2026-09-14T12:10:00.000Z' },
    ]
    expect(lastMarkerPoint({ deploy, samples })).toEqual({
      lat: 29.52,
      lon: -94.78,
      time: new Date('2026-09-14T12:10:00.000Z').getTime(),
    })
  })

  it('refuses a leg shorter than the fixes that measured it', () => {
    // 15 m of movement with ±10 m fixes is not a slow current, it is two
    // noisy positions. The bearing off it is meaningless, and it would reach
    // the datum through "Use as current".
    const fifteenMetresNM = 15 / 1852
    expect(driftLegIsMeaningful(fifteenMetresNM, 10)).toBe(false)

    // 5 minutes at 1 kn is ~154 m — comfortably a measurement.
    const fiveMinutesAtOneKnot = 1 * (DRIFT_SAMPLE_SECONDS / 3600)
    expect(driftLegIsMeaningful(fiveMinutesAtOneKnot, 10)).toBe(true)
  })

  it('scales what it demands to how good the fix actually is', () => {
    const hundredMetresNM = 100 / 1852
    expect(driftLegIsMeaningful(hundredMetresNM, 5)).toBe(true)
    // The same 100 m under a ±50 m fix says nothing at all.
    expect(driftLegIsMeaningful(hundredMetresNM, 50)).toBe(false)
  })

  it('assumes a usable fix rather than waving through an unknown one', () => {
    const tiny = 5 / 1852
    expect(driftLegIsMeaningful(tiny, null)).toBe(false)
  })

  it('samples every five minutes', () => {
    expect(DRIFT_SAMPLE_SECONDS).toBe(300)
  })
})

describe('a drift reading that cannot be believed', () => {
  const good = 1 * (DRIFT_SAMPLE_SECONDS / 3600) // 5 min at 1 kn

  it('accepts an ordinary reading', () => {
    expect(describeDriftLeg(good, 1, 10)).toEqual({ ok: true })
  })

  it('accepts a genuinely fast tide rather than second-guessing the sea', () => {
    // A spring tide through a cut really does run this hard. Refusing it would
    // throw away the truest current reading of the day.
    const r = describeDriftLeg(8 * (DRIFT_SAMPLE_SECONDS / 3600), 8, 10)
    expect(r.ok).toBe(true)
  })

  it('refuses a leg inside the noise floor, and says to wait', () => {
    const r = describeDriftLeg(5 / 1852, 0.03, 10)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.why).toMatch(/Leave it longer/)
  })

  it('refuses a speed no water reaches, and says to fix alongside', () => {
    // Found by driving the app: a fix taken under way produced "drift 180.53
    // kn", and nothing stopped that reaching the datum through "Use as
    // current".
    const r = describeDriftLeg(2, 180.53, 5)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.why).toMatch(/faster than any current/)
  })

  it('puts the ceiling past the sea and short of a bad fix', () => {
    expect(MAX_PLAUSIBLE_DRIFT_KTS).toBe(20)
    expect(describeDriftLeg(good, 19.9, 5).ok).toBe(true)
    expect(describeDriftLeg(good, 20.1, 5).ok).toBe(false)
  })
})

describe('observationPosition — where a conditions reading was taken', () => {
  const now = Date.parse('2026-10-02T12:00:00Z')
  const fix = { lat: 29.6, lon: -94.9, timestamp: now - 60_000 }

  it('a reading from the boat is at its recent fix', () => {
    // The command fan-out needs a position for a conditions record and used to
    // fall back to the incident's LKP; with neither, the reading never reached
    // command (live database, 2026-10-02).
    expect(observationPosition({ fix, nowMs: now })).toEqual({ lat: 29.6, lon: -94.9 })
  })

  it('a stale or missing fix gives no position rather than a wrong one', () => {
    expect(observationPosition({ fix: { ...fix, timestamp: now - 11 * 60_000 }, nowMs: now })).toBeNull()
    expect(observationPosition({ fix: null, nowMs: now })).toBeNull()
  })

  it('a reading off a drift marker is at the marker: retrieve, else its newest sample, else deploy', () => {
    const deploy = { lat: 29.5, lon: -94.8, time: '2026-10-02T11:00:00Z' }
    const sample = { lat: 29.51, lon: -94.79, time: '2026-10-02T11:05:00Z' }
    expect(observationPosition({ fix, nowMs: now, marker: { deploy } })).toEqual({ lat: 29.5, lon: -94.8 })
    expect(observationPosition({ fix, nowMs: now, marker: { deploy, samples: [sample] } })).toEqual({ lat: 29.51, lon: -94.79 })
    expect(
      observationPosition({ fix, nowMs: now, marker: { deploy, samples: [sample], retrieve: { lat: 29.52, lon: -94.78, time: '2026-10-02T11:30:00Z' } } }),
    ).toEqual({ lat: 29.52, lon: -94.78 })
  })
})

describe('the datum over a time when the wind and current changed', () => {
  const H = 3_600_000
  const L = { lat: 29.5, lon: -94.8, time: 0 }
  const person = searchObjectType('person_in_water')
  const run = (over: Partial<Parameters<typeof computeDatumFromHistory>[0]>) =>
    computeDatumFromHistory({ lkp: L, at: 5 * H, objectType: person, lkpErrorNM: 0.1, wind: [], current: [], ...over })

  it('a current that turned: 3 h east at 1 kn, 2 h west at 1 kn', () => {
    const d = run({ current: [{ atMs: 3 * H, towardDeg: 270, kts: 1 }, { atMs: 0, towardDeg: 90, kts: 1 }] })
    expect(d.driftDistanceNM).toBeCloseTo(1, 6)
    expect(d.driftBearingDeg).toBeCloseTo(90, 6)
    // sqrt(0.1² + 0.1² + (0.3 x 5)²) = 1.5067
    expect(d.totalErrorNM).toBeCloseTo(Math.sqrt(0.01 + NAV_ERROR_NM ** 2 + 2.25), 6)
    expect(d.steps.map((s) => [s.fromMs / H, s.toMs / H, s.current!.towardDeg])).toEqual([[0, 3, 90], [3, 5, 270]])
  })
  it('the first reading stands for the time before it, and is marked', () => {
    const d = run({ current: [{ atMs: 2 * H, towardDeg: 90, kts: 1 }] })
    expect(d.driftDistanceNM).toBeCloseTo(5, 6)
    expect(d.steps.map((s) => s.currentTakenLater)).toEqual([true, false])
  })
  it('a current that already has the wind in it: the wind is not added again', () => {
    const wind = [{ atMs: 0, fromDeg: 270, kts: 10 }]
    const both = run({ wind, current: [{ atMs: 0, towardDeg: 90, kts: 1 }] })
    const once = run({ wind, current: [{ atMs: 0, towardDeg: 90, kts: 1, includesWind: true }] })
    // Leeway 0.96 % of 10 kn = 0.096 kn downwind, east.
    expect(both.driftDistanceNM).toBeCloseTo(5 * 1.096, 6)
    expect(once.driftDistanceNM).toBeCloseTo(5, 6)
    expect(once.divergenceNM).toBe(0)
  })
  it('the radius takes in the left and the right datum', () => {
    // 10 kn for 10 h: downwind 0.96 NM, and 0.0054 x 10 x 10 = 0.54 NM each way.
    const d = run({ at: 10 * H, wind: [{ atMs: 0, fromDeg: 0, kts: 10 }] })
    expect(d.divergenceNM).toBeCloseTo(1.08, 6)
    const e = Math.sqrt(0.01 + NAV_ERROR_NM ** 2 + (0.3 * 0.96) ** 2)
    expect(d.sideRadiusNM).toBeCloseTo(1.1 * e, 6)
    // The old radius, 1.1 x E = 0.35, did not even reach the left datum, 0.54 away.
    expect(d.sideRadiusNM).toBeLessThan(0.54)
    expect(d.searchRadiusNM).toBeCloseTo(1.1 * e + 0.54, 6)
    expect(d.twoAreas).toBe(false)
  })
  it('two sides more than four times the error apart are two searches', () => {
    // 0.096 kn against the wind push: nothing travelled, so E = sqrt(0.02) = 0.141;
    // the sides are 0.648 NM apart after 6 h, and 4 x 0.141 = 0.566.
    const d = run({ at: 6 * H, wind: [{ atMs: 0, fromDeg: 0, kts: 10 }], current: [{ atMs: 0, towardDeg: 0, kts: 0.096 }] })
    expect(d.divergenceNM).toBeCloseTo(0.648, 6)
    expect(d.twoAreas).toBe(true)
    expect(d.searchRadiusNM).toBe(d.sideRadiusNM)
  })
  it('time has passed and nothing was read: the drift is not known', () => {
    expect(run({})).toMatchObject({ driftUnknown: true, windUnknown: true, currentUnknown: true })
    expect(run({ at: 0 }).driftUnknown).toBe(false)
    expect(run({ current: [{ atMs: 0, towardDeg: 0, kts: 0 }] })).toMatchObject({ driftUnknown: false, windUnknown: true, currentUnknown: false })
  })
})
