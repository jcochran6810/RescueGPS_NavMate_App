import { describe, it, expect } from 'vitest'
import {
  expandingSquare,
  expandingSquareLegsFor,
  sectorSearch,
  parallelSweep,
  creepingLine,
  PUBLISHED_ROWS,
  sweepWidthNM,
  type PublishedRow,
  coverageFactor,
  podForCoverage,
  spacingForPOD,
  cumulativePOD,
  patternTimeHours,
  recommendPattern,
  PATTERN_GENERATOR_ID,
  SEA_CLASSES,
  sectorCoverage,
  suggestedSectorRadiusNM,
  suggestedSpacing,
  type SeaClass,
} from './search'
import { haversineNM, bearingDeg } from './geo'
import { SEARCH_OBJECT_TYPES } from './sar'

const DATUM = { lat: 29.5, lon: -94.8 }

/** Local flat-earth NM offsets from the datum, for asserting geometry. */
function offsetNM(p: { lat: number; lon: number }) {
  const north = haversineNM(DATUM.lat, DATUM.lon, p.lat, DATUM.lon) *
    Math.sign(p.lat - DATUM.lat)
  const east = haversineNM(p.lat, DATUM.lon, p.lat, p.lon) *
    Math.sign(p.lon - DATUM.lon)
  return { north, east }
}

describe('expanding square', () => {
  it('follows the IAMSAR leg law: 1S, 1S, 2S, 2S, 3S… with 90° starboard turns', () => {
    const s = 0.5
    const plan = expandingSquare(DATUM, s, 8, 0)
    expect(plan.csp).toEqual(DATUM)
    expect(plan.legs).toHaveLength(8)
    const lengths = plan.legs.map((l) => l.lengthNM)
    const expected = [1, 1, 2, 2, 3, 3, 4, 4].map((k) => k * s)
    lengths.forEach((len, i) => expect(len).toBeCloseTo(expected[i], 2))
    const courses = plan.legs.map((l) => Math.round(l.courseDeg) % 360)
    expect(courses).toEqual([0, 90, 180, 270, 0, 90, 180, 270])
  })

  it('traces the known spiral: after 4m legs the square half-width is m × S', () => {
    // In S units the corners land at (0,1), (1,1), (1,-1), (-1,-1),
    // (-1,2), (2,2), (2,-2), (-2,-2) — north first, then starboard.
    const s = 0.5
    const plan = expandingSquare(DATUM, s, 8, 0)
    const unit = (v: number) => {
      const r = Math.round((v / s) * 10) / 10
      return r === 0 ? 0 : r // normalise -0
    }
    const grid = plan.points.slice(1).map((p) => {
      const o = offsetNM(p)
      return [unit(o.east), unit(o.north)]
    })
    expect(grid).toEqual([
      [0, 1], [1, 1], [1, -1], [-1, -1],
      [-1, 2], [2, 2], [2, -2], [-2, -2],
    ])
  })

  it('sizes the leg count to sweep the search radius', () => {
    expect(expandingSquareLegsFor(0.5, 0.1)).toBe(20)
    expect(expandingSquareLegsFor(1, 0.5)).toBe(8)
    expect(expandingSquareLegsFor(10, 0.1)).toBe(40) // capped
    expect(expandingSquareLegsFor(0.05, 0.5)).toBe(4) // floored
  })
})

describe('sector search', () => {
  it('is nine legs, all of length R, every third returning to the datum', () => {
    const plan = sectorSearch(DATUM, 2, 45)
    expect(plan.legs).toHaveLength(9)
    for (const leg of plan.legs) expect(leg.lengthNM).toBeCloseTo(2, 1)
    // Points 3, 6, 9 are the datum again.
    for (const i of [3, 6, 9]) {
      expect(plan.points[i].lat).toBeCloseTo(DATUM.lat, 6)
      expect(plan.points[i].lon).toBeCloseTo(DATUM.lon, 6)
    }
  })

  it('first leg heads the requested (drift) direction, triangles 120° apart', () => {
    const plan = sectorSearch(DATUM, 2, 45)
    expect(plan.legs[0].courseDeg).toBeCloseTo(45, 0)
    expect(plan.legs[3].courseDeg).toBeCloseTo(285, 0)
    expect(plan.legs[6].courseDeg).toBeCloseTo(165, 0)
  })

  it('runs the nine legs in the order command draws them, straight on through the datum', () => {
    // By hand, R = 2 NM, first leg north. A point 060 from the datum is
    // 2 cos 60 = 1 NM north and 2 sin 60 = 1.7321 NM east; the others are its
    // mirror images. The command system's own code gives the same ten points.
    const E = 1.7321
    const byHand: [course: number, north: number, east: number][] = [
      [0, 2, 0], [120, 1, E], [240, 0, 0],
      [240, -1, -E], [0, 1, -E], [120, 0, 0],
      [120, -1, E], [240, -2, 0], [0, 0, 0],
    ]
    const plan = sectorSearch(DATUM, 2, 0)
    byHand.forEach(([course, north, east], i) => {
      const off = Math.abs(plan.legs[i].courseDeg - course)
      expect(Math.min(off, 360 - off), `leg ${i + 1}`).toBeLessThan(0.1)
      const at = offsetNM(plan.points[i + 1])
      expect(at.north, `leg ${i + 1} north`).toBeCloseTo(north, 2)
      expect(at.east, `leg ${i + 1} east`).toBeCloseTo(east, 2)
    })
  })
})

describe('parallel sweep', () => {
  it('centres the datum in the swept box', () => {
    const plan = parallelSweep(DATUM, 2, 0.5, 4, 90)
    // Legs run east (90°): box is 2 NM along, (4-1)×0.5 across. The mean of
    // all corners should be the datum.
    const offs = plan.points.map(offsetNM)
    const meanN = offs.reduce((a, o) => a + o.north, 0) / offs.length
    const meanE = offs.reduce((a, o) => a + o.east, 0) / offs.length
    expect(meanN).toBeCloseTo(0, 1)
    expect(meanE).toBeCloseTo(0, 1)
  })

  it('alternates search legs with S-length connectors', () => {
    const plan = parallelSweep(DATUM, 2, 0.5, 3, 0)
    const search = plan.legs.filter((l) => l.kind === 'search')
    const conn = plan.legs.filter((l) => l.kind === 'connector')
    expect(search).toHaveLength(3)
    expect(conn).toHaveLength(2)
    for (const l of search) expect(l.lengthNM).toBeCloseTo(2, 1)
    for (const l of conn) expect(l.lengthNM).toBeCloseTo(0.5, 2)
    expect(plan.totalNM).toBeCloseTo(3 * 2 + 2 * 0.5, 1)
  })
})

describe('creeping line', () => {
  it('runs legs across the advance direction and creeps along it', () => {
    // Advance north (0°): legs run east/west, each connector steps north.
    const plan = creepingLine(DATUM, 1, 0.25, 3, 0)
    const search = plan.legs.filter((l) => l.kind === 'search')
    const conn = plan.legs.filter((l) => l.kind === 'connector')
    expect(search).toHaveLength(3)
    expect(Math.round(search[0].courseDeg)).toBe(90)
    expect(Math.round(search[1].courseDeg)).toBe(270)
    for (const l of conn) {
      expect(Math.round(l.courseDeg) % 360).toBe(0)
      expect(l.lengthNM).toBeCloseTo(0.25, 2)
    }
  })

  it('puts the datum in the middle of the swept box', () => {
    // Replaced 2026-12-28. This used to assert that the FIRST leg was centred
    // on the datum, which pinned the fault: the pattern then swept only the
    // down-drift side. By hand, 5 legs 0.4 NM apart reach 0.8 NM either side
    // of the middle one, so that one must be the leg through the datum.
    const plan = creepingLine(DATUM, 2, 0.4, 5, 0)
    const legs = plan.legs.filter((l) => l.kind === 'search')
    const mid = (l: (typeof legs)[number]) =>
      offsetNM({ lat: (l.from.lat + l.to.lat) / 2, lon: (l.from.lon + l.to.lon) / 2 })
    expect(mid(legs[0]).north).toBeCloseTo(-0.8, 2)
    expect(mid(legs[2]).north).toBeCloseTo(0, 2)
    expect(mid(legs[4]).north).toBeCloseTo(0.8, 2)
    for (const l of legs) expect(mid(l).east).toBeCloseTo(0, 2)
  })
})

describe('sweep width, coverage and POD', () => {
  /*
   * The figures below are typed from the book, not taken from the code: Table
   * H-19 (small boat) and Table H-10 of the U.S. Coast Guard Addendum,
   * COMDTINST 16130.2I, and its night rule H.4.2.3(a)(4), "no more than ten
   * (10) percent of their daylight values".
   */
  it('a person from a small boat in clear weather is 0.3 NM: Table H-19', () => {
    // Replaced 2026-12-28. This used to expect 0.4, 0.2 and 0.3 from a table
    // with no published source: a third too wide for a person.
    expect(sweepWidthNM('low', {})).toBeCloseTo(0.3, 9)
    expect(sweepWidthNM('low', { visibilityNM: 10 })).toBeCloseTo(0.3, 9)
    expect(sweepWidthNM('low', { visibilityNM: null })).toBeCloseTo(0.3, 9)
    // A lifejacket widens the strip for a low aircraft only (H.3.5.4(d)).
    for (const key of ['person_in_water', 'person_with_pfd', 'person_scuba']) {
      const t = SEARCH_OBJECT_TYPES.find((o) => o.key === key)!
      expect(sweepWidthNM(t.visibility, { seenAs: t.seenAs }), key).toBeCloseTo(0.3, 9)
    }
  })

  it.each([
    // Seas up to 3 ft, over 3 to 5 ft, over 5 ft, at 10 NM visibility.
    ['person_in_water', 0.3, 0.15, 0.075],
    ['raft_1', 2.3, 1.15, 0.575],
    ['power_boat_15', 1.5, 0.75, 0.375],
    ['power_boat_20', 3.3, 1.65, 0.825],
    ['sail_boat_15', 3.0, 1.5, 0.75],
  ] as const)('%s by day, and at most a tenth of it at night', (seenAs, calm, moderate, rough) => {
    const w = (sea: SeaClass, night: boolean) => sweepWidthNM('low', { seenAs, sea, night, visibilityNM: 10 })
    expect([w('calm', false), w('moderate', false), w('rough', false)].map((n) => n.toFixed(6))).toEqual(
      [calm, moderate, rough].map((n) => n.toFixed(6)),
    )
    expect([w('calm', true), w('moderate', true), w('rough', true)].map((n) => n.toFixed(6))).toEqual(
      [calm / 10, moderate / 10, rough / 10].map((n) => n.toFixed(6)),
    )
  })

  it('is narrower the less far you can see', () => {
    // Small boat columns at 5, 3 and 1 NM. The raft at 5 NM used to be held at
    // 1.5 by the unsourced table; the book prints 1.7.
    const calm = (seenAs: PublishedRow, visibility: 'low' | 'medium' | 'high') =>
      [5, 3, 1].map((visibilityNM) => sweepWidthNM(visibility, { visibilityNM, seenAs }))
    expect(calm('person_in_water', 'low')).toEqual([0.3, 0.2, 0.2])
    expect(calm('raft_1', 'medium')).toEqual([1.7, 1.3, 0.7])
    expect(calm('power_boat_20', 'high')).toEqual([2.2, 1.5, 0.8])
    // Between two columns, in proportion: half way from 0.2 to 0.3.
    expect(sweepWidthNM('low', { visibilityNM: 4 })).toBeCloseTo(0.25, 9)
  })

  it('comes down in proportion under 1 NM, where nothing is published', () => {
    expect(sweepWidthNM('low', { visibilityNM: 0.5 })).toBeCloseTo(0.1, 9)
    expect(sweepWidthNM('low', { visibilityNM: 0.25 })).toBeCloseTo(0.05, 9)
    expect(sweepWidthNM('high', { visibilityNM: 0.5 })).toBeCloseTo(0.4, 9)
  })

  it('takes the sea off in fog too, and a tenth is left at night', () => {
    expect(sweepWidthNM('high', { visibilityNM: 1, sea: 'moderate' })).toBeCloseTo(0.4, 9)
    expect(sweepWidthNM('high', { visibilityNM: 1, sea: 'rough' })).toBeCloseTo(0.2, 9)
    expect(sweepWidthNM('low', { visibilityNM: 1, night: true })).toBeCloseTo(0.02, 9)
  })

  it('the wind takes it off as well, and the worse of wind and sea counts: Table H-10', () => {
    // "Winds >15 to 25 kts or seas >3 to 5 ft 0.5", "> 25 kts or > 5 ft 0.25".
    const w = (windKts: number | null, sea: SeaClass = 'calm') => sweepWidthNM('low', { windKts, sea })
    expect(w(null)).toBeCloseTo(0.3, 9)
    expect(w(15)).toBeCloseTo(0.3, 9)
    expect(w(15.1)).toBeCloseTo(0.15, 9)
    expect(w(20)).toBeCloseTo(0.15, 9)
    expect(w(25)).toBeCloseTo(0.15, 9)
    expect(w(30)).toBeCloseTo(0.075, 9)
    // Not both: the row with more correction, once.
    expect(w(20, 'moderate')).toBeCloseTo(0.15, 9)
    expect(w(20, 'rough')).toBeCloseTo(0.075, 9)
    expect(w(5, 'moderate')).toBeCloseTo(0.15, 9)
  })

  it('the sea steps break where the table does: at 3 and at 5 ft', () => {
    // "Rough" used to start at 6 ft, so 5 to 6 ft seas got twice the width.
    expect(SEA_CLASSES.map((s) => s.label)).toEqual([
      'Calm (up to 3 ft)', 'Moderate (over 3 to 5 ft)', 'Rough (over 5 ft)',
    ])
  })

  it('in half a mile of fog, a pass at the clear-weather spacing finds 28 % and not 63 %', () => {
    // C = 0.1 / 0.3 = 0.3333, and 1 - e^-0.3333 = 0.2835.
    const clear = sweepWidthNM('low', {})
    expect(podForCoverage(coverageFactor(clear, clear))).toBeCloseTo(0.632, 3)
    expect(podForCoverage(coverageFactor(sweepWidthNM('low', { visibilityNM: 0.5 }), clear))).toBeCloseTo(0.2835, 4)
  })

  it('at 0.4 NM lanes one pass for a person finds 53 %, not 63 %', () => {
    // 1 - e^-(0.3 / 0.4) = 0.5276.
    expect(podForCoverage(coverageFactor(sweepWidthNM('low', {}), 0.4))).toBeCloseTo(0.5276, 4)
  })

  it('a person: 0.1 NM lanes on a first search, in proportion over 0.5 NM of error, never wider than the width', () => {
    // H.5.4.4: 0.1 NM at a probable error of 0.5 NM or less; "increased
    // proportionally" above it, so 0.1 x 0.8 / 0.5 = 0.16 and 0.1 x 2 / 0.5 = 0.4.
    const lanes = (errorNM: number | null, sweepNM = 0.3) => suggestedSpacing({ sweepNM, person: true, errorNM })
    expect(lanes(0.15)).toEqual({ spacingNM: 0.1, rule: 'first_search_person' })
    expect(lanes(0.5)).toEqual({ spacingNM: 0.1, rule: 'first_search_person' })
    expect(lanes(0.8)).toEqual({ spacingNM: 0.16, rule: 'first_search_person' })
    expect(lanes(2)).toEqual({ spacingNM: 0.3, rule: 'sweep_width' })
    // Nothing says how good the position is: the closest.
    expect(lanes(null)).toEqual({ spacingNM: 0.1, rule: 'first_search_person' })
    // Over 5 ft of sea 0.075, at night 0.03: no boat steers lanes that close.
    expect(lanes(0.15, 0.075)).toEqual({ spacingNM: 0.1, rule: 'closest_lanes' })
    expect(lanes(3, 0.03)).toEqual({ spacingNM: 0.1, rule: 'closest_lanes' })
  })

  it('anything else: one sweep width, and never closer than 0.1 NM', () => {
    const lanes = (sweepNM: number) => suggestedSpacing({ sweepNM, person: false, errorNM: 0.2 })
    expect(lanes(2.3)).toEqual({ spacingNM: 2.3, rule: 'sweep_width' })
    expect(lanes(0.0575)).toEqual({ spacingNM: 0.1, rule: 'closest_lanes' })
  })

  it('a sector search: twice the sweep width or the edge of the area, and what one pass finds', () => {
    // 3.4.2.1(c): a person, 2 x 0.3 = 0.6 NM. It used to be 2 NM at the least.
    expect(suggestedSectorRadiusNM(0.18, 0.3)).toBeCloseTo(0.6, 9)
    expect(suggestedSectorRadiusNM(0.9, 0.3)).toBeCloseTo(0.9, 9)
    expect(suggestedSectorRadiusNM(9, 0.3)).toBe(5)
    // A raft, 2 x 2.3: held at the 2 NM it was.
    expect(suggestedSectorRadiusNM(0.18, 2.3)).toBe(2)
    // 2.86 x 0.3 / 2 = 0.429 and 1 - e^-0.429 = 0.349; with 0.6, 1.43 and 0.761.
    expect(sectorCoverage(0.3, 2)).toBeCloseTo(0.429, 9)
    expect(podForCoverage(sectorCoverage(0.3, 2))).toBeCloseTo(0.349, 3)
    expect(podForCoverage(sectorCoverage(0.3, 0.6))).toBeCloseTo(0.761, 3)
    // The book's own way: nine legs of track times the width, over the circle.
    const laid = sectorSearch(DATUM, 0.6)
    expect((laid.totalNM * 0.3) / (Math.PI * 0.36)).toBeCloseTo(1.43, 2)
  })

  it('every object says which published row it is read as, and when that is only the nearest', () => {
    for (const t of SEARCH_OBJECT_TYPES) expect(PUBLISHED_ROWS, t.key).toHaveProperty(t.seenAs)
    expect(SEARCH_OBJECT_TYPES.filter((t) => t.noPublishedRow).map((t) => t.key)).toEqual([
      'kayak_sea', 'canoe', 'surfboard', 'standup_paddleboard', 'wooden_plank', 'cooler_small',
    ])
  })

  it('C = W/S and POD = 1 − e^(−C); C = 1 gives the doctrine 63.2 %', () => {
    expect(coverageFactor(0.5, 0.5)).toBe(1)
    expect(podForCoverage(1)).toBeCloseTo(0.632, 3)
    expect(podForCoverage(2)).toBeCloseTo(0.865, 3)
    expect(podForCoverage(3)).toBeCloseTo(0.95, 2)
  })

  it('Koopman spacing inverts the POD formula', () => {
    const s = spacingForPOD(0.4, 0.632)
    expect(coverageFactor(0.4, s)).toBeCloseTo(1, 2)
    expect(spacingForPOD(0.4, 0)).toBeNaN()
    expect(spacingForPOD(0.4, 1)).toBeNaN()
  })

  it('cumulative POD combines independent passes', () => {
    expect(cumulativePOD([0.5, 0.5])).toBeCloseTo(0.75, 5)
    expect(cumulativePOD([])).toBe(0)
  })
})

describe('timing and selection', () => {
  it('adds a turnaround allowance per turn', () => {
    // 12 NM at 6 kn = 2 h, plus 10 turns × 2 min.
    expect(patternTimeHours(12, 6, 10)).toBeCloseTo(2 + 20 / 60, 5)
    expect(patternTimeHours(12, 0, 10)).toBeNaN()
  })

  it('recommends per the ontology selection rules', () => {
    expect(recommendPattern({ radiusNM: 0.3, driftKts: 0 }).code).toBe('SS')
    expect(recommendPattern({ radiusNM: 0.8, driftKts: 0 }).code).toBe('VS')
    expect(recommendPattern({ radiusNM: 2, driftKts: 1 }).code).toBe('CL')
    expect(recommendPattern({ radiusNM: 3, driftKts: 0 }).code).toBe('PS')
  })

  it('names the RescueGPS field_assignments generator ids', () => {
    expect(PATTERN_GENERATOR_ID.SS).toBe('expanding-square')
    expect(PATTERN_GENERATOR_ID.VS).toBe('sector')
    expect(PATTERN_GENERATOR_ID.PS).toBe('parallel')
    expect(PATTERN_GENERATOR_ID.CL).toBe('creeping-line')
  })
})

describe('pattern legs are steerable', () => {
  it('every leg course matches the bearing from its start to its end', () => {
    const plans = [
      expandingSquare(DATUM, 0.5, 8, 30),
      sectorSearch(DATUM, 2, 10),
      parallelSweep(DATUM, 2, 0.5, 4, 45),
      creepingLine(DATUM, 1, 0.25, 4, 120),
    ]
    for (const plan of plans) {
      for (const leg of plan.legs) {
        const brg = bearingDeg(leg.from.lat, leg.from.lon, leg.to.lat, leg.to.lon)
        const diff = Math.abs(((leg.courseDeg - brg + 540) % 360) - 180)
        expect(diff).toBeLessThan(1)
      }
    }
  })
})
