import { describe, it, expect } from 'vitest'
import {
  parseStationList,
  parsePredictions,
  parseNoaaTime,
  nearestStations,
  tideNow,
  formatTideHeight,
  formatTideClock,
  type TideExtreme,
  tideHeightNow,
  stationReaches,
  tideAtPlace,
} from './tides'

const GALVESTON = {
  id: '8771450',
  name: 'Galveston Pier 21, TX',
  state: 'TX',
  lat: 29.31,
  lng: -94.7933,
}

describe('parseStationList', () => {
  it('reads the documented shape', () => {
    const list = parseStationList({ count: 1, stations: [GALVESTON] })
    expect(list).toEqual([
      {
        id: '8771450',
        name: 'Galveston Pier 21, TX',
        state: 'TX',
        lat: 29.31,
        lon: -94.7933,
      },
    ])
  })

  it('accepts lon as well as lng', () => {
    const [s] = parseStationList({
      stations: [{ id: '1', name: 'A', lat: 10, lon: -20 }],
    })
    expect(s.lon).toBe(-20)
  })

  it('reads coordinates delivered as strings', () => {
    const [s] = parseStationList({
      stations: [{ id: '1', name: 'A', lat: '29.31', lng: '-94.79' }],
    })
    expect(s.lat).toBeCloseTo(29.31)
    expect(s.lon).toBeCloseTo(-94.79)
  })

  it('drops a station with no longitude rather than putting it on the meridian', () => {
    // Number(null) and Number('') are both 0, so a missing longitude would
    // otherwise become a station in the Gulf of Guinea and win every
    // nearest-station lookup on the planet.
    const list = parseStationList({
      stations: [
        { id: '1', name: 'Broken', lat: 29.31, lng: null },
        { id: '2', name: 'Broken too', lat: 29.31, lng: '' },
        GALVESTON,
      ],
    })
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe('8771450')
  })

  it('drops a station with out-of-range coordinates', () => {
    const list = parseStationList({
      stations: [{ id: '1', name: 'Nowhere', lat: 95, lng: -94 }, GALVESTON],
    })
    expect(list.map((s) => s.id)).toEqual(['8771450'])
  })

  it('throws on a payload that is not a station list', () => {
    expect(() => parseStationList({})).toThrow(/station list/i)
    expect(() => parseStationList('<html>error</html>')).toThrow(/station list/i)
  })

  it('throws when every station is unusable rather than reporting none nearby', () => {
    expect(() =>
      parseStationList({ stations: [{ id: '1', name: 'Broken', lat: null, lng: null }] }),
    ).toThrow(/no usable/i)
  })
})

describe('parseNoaaTime', () => {
  it('reads a CO-OPS timestamp as GMT', () => {
    expect(parseNoaaTime('2026-08-06 14:42')?.toISOString()).toBe(
      '2026-08-06T14:42:00.000Z',
    )
  })

  it('rejects anything that is not a timestamp', () => {
    expect(parseNoaaTime('')).toBeNull()
    expect(parseNoaaTime('tomorrow')).toBeNull()
  })
})

describe('parsePredictions', () => {
  const payload = {
    predictions: [
      { t: '2026-08-06 12:58', v: '-0.234', type: 'L' },
      { t: '2026-08-06 06:42', v: '2.145', type: 'H' },
    ],
  }

  it('reads highs and lows and puts them in time order', () => {
    const out = parsePredictions(payload)
    expect(out.map((e) => e.type)).toEqual(['H', 'L'])
    expect(out[0].heightFt).toBeCloseTo(2.145)
    expect(out[1].heightFt).toBeCloseTo(-0.234)
    expect(out[0].at.toISOString()).toBe('2026-08-06T06:42:00.000Z')
  })

  it('surfaces the NOAA error message instead of an empty tide table', () => {
    expect(() =>
      parsePredictions({ error: { message: 'No Predictions data was found.' } }),
    ).toThrow(/No Predictions data was found/)
  })

  it('throws on an unrecognised payload', () => {
    expect(() => parsePredictions({ data: [] })).toThrow(/predictions/i)
  })

  it('skips a row with a missing height rather than calling it zero feet', () => {
    const out = parsePredictions({
      predictions: [
        { t: '2026-08-06 06:42', v: '', type: 'H' },
        { t: '2026-08-06 12:58', v: '-0.2', type: 'L' },
      ],
    })
    expect(out).toHaveLength(1)
    expect(out[0].type).toBe('L')
  })
})

describe('nearestStations', () => {
  const stations = [
    { id: 'gal', name: 'Galveston Pier 21', state: 'TX', lat: 29.31, lon: -94.7933 },
    { id: 'fpt', name: 'Freeport', state: 'TX', lat: 28.95, lon: -95.31 },
    { id: 'hou', name: 'Houston Ship Channel', state: 'TX', lat: 29.73, lon: -95.08 },
    { id: 'spi', name: 'South Padre Island', state: 'TX', lat: 26.07, lon: -97.17 },
  ]

  it('sorts by distance from the position', () => {
    // A position in the Houston Ship Channel.
    const near = nearestStations(30.013, -95.1855, stations, 3)
    expect(near.map((s) => s.id)).toEqual(['hou', 'gal', 'fpt'])
    expect(near[0].distanceNM).toBeLessThan(20)
  })

  it('reports the bearing to each station', () => {
    const [nearest] = nearestStations(30.013, -95.1855, stations, 1)
    // Houston Ship Channel gauge is south and slightly east of that position.
    expect(nearest.bearingDeg).toBeGreaterThan(150)
    expect(nearest.bearingDeg).toBeLessThan(200)
  })

  it('honours the limit', () => {
    expect(nearestStations(30, -95, stations, 2)).toHaveLength(2)
    expect(nearestStations(30, -95, stations, 0)).toHaveLength(0)
  })

  it('returns nothing without a position', () => {
    expect(nearestStations(Number.NaN, -95, stations)).toEqual([])
  })
})

describe('tideNow', () => {
  const extremes: TideExtreme[] = [
    { at: new Date('2026-08-06T06:00:00Z'), heightFt: 2.1, type: 'H' },
    { at: new Date('2026-08-06T12:00:00Z'), heightFt: -0.2, type: 'L' },
    { at: new Date('2026-08-06T18:00:00Z'), heightFt: 1.9, type: 'H' },
  ]

  it('is falling on the way to a low', () => {
    const s = tideNow(new Date('2026-08-06T09:00:00Z'), extremes)
    expect(s.trend).toBe('falling')
    expect(s.next?.type).toBe('L')
    expect(s.previous?.type).toBe('H')
  })

  it('is rising on the way to a high', () => {
    const s = tideNow(new Date('2026-08-06T15:00:00Z'), extremes)
    expect(s.trend).toBe('rising')
    expect(s.nextHigh?.at.toISOString()).toBe('2026-08-06T18:00:00.000Z')
    expect(s.nextLow).toBeNull()
  })

  it('reports both next high and next low when both are ahead', () => {
    const s = tideNow(new Date('2026-08-06T07:00:00Z'), extremes)
    expect(s.nextLow?.at.toISOString()).toBe('2026-08-06T12:00:00.000Z')
    expect(s.nextHigh?.at.toISOString()).toBe('2026-08-06T18:00:00.000Z')
  })

  it('falls back to the last extreme once the table runs out', () => {
    const s = tideNow(new Date('2026-08-07T00:00:00Z'), extremes)
    expect(s.trend).toBe('falling')
    expect(s.next).toBeNull()
  })

  it('says unknown rather than guessing with no data', () => {
    expect(tideNow(new Date(), []).trend).toBe('unknown')
  })

  it('does not depend on the order it was handed', () => {
    const shuffled = [extremes[2], extremes[0], extremes[1]]
    expect(tideNow(new Date('2026-08-06T09:00:00Z'), shuffled).next?.type).toBe('L')
  })
})

describe('formatting', () => {
  it('renders heights to a tenth of a foot', () => {
    expect(formatTideHeight(2.145)).toBe('2.1 ft')
    expect(formatTideHeight(0)).toBe('0.0 ft')
  })

  it('renders a negative height with a real minus sign', () => {
    expect(formatTideHeight(-0.24)).toBe('−0.2 ft')
  })

  it('renders unknown values as an em dash', () => {
    expect(formatTideHeight(Number.NaN)).toBe('—')
    expect(formatTideClock(null)).toBe('—')
  })
})

describe('tideHeightNow', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 8, 19, h, 0, 0))
  const extremes = [
    { at: at(0), heightFt: 0.5, type: 'L' as const },
    { at: at(6), heightFt: 4.5, type: 'H' as const },
    { at: at(12), heightFt: 0.9, type: 'L' as const },
  ]

  it('is exact at each extreme', () => {
    expect(tideHeightNow(at(0), extremes)!).toBeCloseTo(0.5, 6)
    expect(tideHeightNow(at(6), extremes)!).toBeCloseTo(4.5, 6)
  })

  it('is the midpoint halfway between two extremes', () => {
    // Half-cosine: cos(π/2) is zero, so the level is the mean of the pair.
    expect(tideHeightNow(at(3), extremes)!).toBeCloseTo(2.5, 6)
    expect(tideHeightNow(at(9), extremes)!).toBeCloseTo(2.7, 6)
  })

  it('rises through the flood and falls through the ebb', () => {
    const early = tideHeightNow(at(1), extremes)!
    const late = tideHeightNow(at(5), extremes)!
    expect(early).toBeLessThan(late)
    expect(tideHeightNow(at(7), extremes)!).toBeGreaterThan(
      tideHeightNow(at(11), extremes)!,
    )
  })

  /*
   * Off the end of the predictions this would be extrapolation, and this
   * number goes under a boat rather than on a table.
   */
  it('refuses to guess outside the predictions it holds', () => {
    expect(tideHeightNow(at(13), extremes)).toBeNull()
    expect(tideHeightNow(new Date(Date.UTC(2026, 8, 18)), extremes)).toBeNull()
    expect(tideHeightNow(at(3), [])).toBeNull()
  })
})

describe('the tide at a place the boat is not at', () => {
  // On one meridian, a minute of latitude is a nautical mile.
  const at = (minutes: number) => ({ lat: 29 + minutes / 60, lon: -94 })
  const station = (id: string, minutes: number) => ({ id, name: id, state: 'TX', ...at(minutes) })
  const NOW = new Date('2026-09-14T12:00:00Z')
  const table = (stationId: string, nextInHours: number, fetchedAt = 0): { stationId: string; extremes: TideExtreme[]; fetchedAt: number } => ({
    stationId, fetchedAt,
    extremes: [
      { at: new Date(NOW.getTime() - 3_600_000), heightFt: 0, type: 'L' },
      { at: new Date(NOW.getTime() + nextInHours * 3_600_000), heightFt: fetchedAt, type: 'H' },
    ],
  })
  const STATIONS = [station('near', 10), station('other', 60)]

  it('is only the table of the station nearest that place', () => {
    expect(tideAtPlace(at(0), STATIONS, [table('other', 3), null], NOW)).toMatchObject({ state: 'missing', station: { id: 'near' } })
    const got = tideAtPlace(at(0), STATIONS, [table('other', 3), table('near', 3)], NOW)
    expect(got).toMatchObject({ state: 'ok', station: { id: 'near' } })
    if (got.state === 'ok') expect(got.station.distanceNM).toBeCloseTo(10, 1)
  })

  it('takes the newer of two tables for it', () => {
    const got = tideAtPlace(at(0), STATIONS, [table('near', 3, 1), table('near', 3, 2)], NOW)
    expect(got.state === 'ok' && got.extremes[1].heightFt).toBe(2)
  })

  it('says a table that has run out is not there', () => {
    expect(tideAtPlace(at(0), STATIONS, [table('near', -0.5)], NOW).state).toBe('missing')
  })

  it('stops at 25 NM, and says when it knows no stations at all', () => {
    expect(tideAtPlace(at(-14), STATIONS, [table('near', 3)], NOW).state).toBe('ok')
    expect(tideAtPlace(at(-16), STATIONS, [table('near', 3)], NOW).state).toBe('far')
    expect(tideAtPlace(at(0), [], [table('near', 3)], NOW).state).toBe('unknown')
  })

  it('is not added to a leg that leaves the station behind', () => {
    const near = station('near', 10)
    expect(stationReaches(near, [at(0), at(30)])).toBe(true)
    expect(stationReaches(near, [at(0), at(36)])).toBe(false)
    expect(stationReaches(near, [at(0), undefined])).toBe(false)
  })
})
