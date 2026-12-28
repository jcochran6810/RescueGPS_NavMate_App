import { describe, expect, it } from 'vitest'
import type { DriftMarkerPayload, DriftSample } from '@/lib/types'
import { markerDrift, pickedUp } from './markers'

/*
 * A drift marker is believed only when it moved further than the two fixes
 * are uncertain, at a speed water can run. "Record drift here" always asked
 * that; "Retrieve here" did not, and its number is the one offered as the
 * current for the whole search.
 *
 * One minute of latitude is one nautical mile, so everything below is due
 * north and can be done in the head.
 */
const LAT = 29.5
const LON = -94.8
const T0 = Date.UTC(2026, 7, 6, 12, 0, 0)
const MIN = 60_000
const north = (metres: number) => LAT + metres / 1852 / 60
const deploy = { lat: LAT, lon: LON, time: new Date(T0).toISOString(), accuracy_m: 5 }
const sample = (metres: number, atMin: number, kts: number): DriftSample => ({
  lat: north(metres), lon: LON, time: new Date(T0 + atMin * MIN).toISOString(),
  set_deg: 0, drift_kts: kts, distance_nm: metres / 1852, hours: atMin / 60,
})
const inWater = (samples?: DriftSample[]): DriftMarkerPayload => ({ marker_type: 'orange', deploy, ...(samples ? { samples } : {}) })
const back = (metres: number, afterMin: number, accuracy = 5) => ({
  lat: north(metres), lon: LON, accuracy, timestamp: T0 + afterMin * MIN,
})

describe('picking a marker up', () => {
  it('gives the drift over the whole time when it went far enough: 926 m in 30 minutes is 1 knot', () => {
    const p = pickedUp(inWater(), back(926, 30))!
    expect(p.drift_kts).toBeCloseTo(1, 2)
    expect(p.set_deg).toBeCloseTo(0, 6)
    expect(p.distance_nm).toBeCloseTo(0.5, 2)
    expect(p.hours).toBeCloseTo(0.5, 9)
    expect(markerDrift(p)).toMatchObject({ reading: { over: 'whole' }, why: null })
  })

  it('a few seconds later, inside the fix error: the pick-up is kept, a drift is not', () => {
    // 9 m in 6 seconds reads as 2.9 knots. Two fixes good to 5 m can be 14 m
    // out between them.
    const p = pickedUp(inWater(), back(9, 0.1))!
    expect(p.retrieve).toMatchObject({ lat: north(9), lon: LON, accuracy_m: 5 })
    expect(p).not.toHaveProperty('set_deg')
    expect(p).not.toHaveProperty('drift_kts')
    expect(p).not.toHaveProperty('distance_nm')
    const { reading, why } = markerDrift(p)
    expect(reading).toBeNull()
    expect(why).toMatch(/not moved further than the position is accurate \(±5 m\)/)
  })

  it('on a jumped position: 10 NM in 30 minutes is 20 kn and more, which no water runs', () => {
    const p = pickedUp(inWater(), back(18_600, 30))!
    expect(p).not.toHaveProperty('drift_kts')
    expect(markerDrift(p).why).toMatch(/20\.1 kn.*faster than any current/)
  })

  it('believes the worse of the two positions', () => {
    // 100 m is plenty for two fixes good to 5 m, and nothing for one good to 50.
    expect(pickedUp(inWater(), back(100, 10))!.drift_kts).toBeCloseTo(0.324, 2)
    expect(pickedUp(inWater(), back(100, 10, 50))!.drift_kts).toBeUndefined()
    const rough = { ...inWater(), deploy: { ...deploy, accuracy_m: 50 } }
    expect(pickedUp(rough, back(100, 10))!.drift_kts).toBeUndefined()
  })

  it('offers the last reading taken in the water when the pick-up says nothing', () => {
    const last = sample(500, 15, 1.1)
    const p = pickedUp(inWater([sample(240, 5, 1.6), last]), back(18_600, 30))!
    expect(markerDrift(p)).toMatchObject({
      reading: { over: 'last', setDeg: 0, driftKts: 1.1, at: last },
      why: expect.stringMatching(/faster than any current/),
    })
  })

  it('is not a pick-up at all when the clock has not moved on', () => {
    expect(pickedUp(inWater(), back(900, 0))).toBeNull()
  })
})

describe('a marker picked up before this was asked', () => {
  it('has its stored drift judged the same way', () => {
    const jumped: DriftMarkerPayload = {
      ...inWater(),
      retrieve: { lat: north(18_600), lon: LON, time: new Date(T0 + 30 * MIN).toISOString(), accuracy_m: 5 },
      set_deg: 0, drift_kts: 20.1, distance_nm: 10.04, hours: 0.5,
    }
    expect(markerDrift(jumped).reading).toBeNull()
  })

  it('has no reading while it is still in the water', () => {
    expect(markerDrift(inWater([sample(500, 15, 1.1)]))).toEqual({ reading: null, why: null })
  })
})
