import { describe, it, expect } from 'vitest'
import {
  parseCoord,
  toDD,
  toDMS,
  toDDM,
  toUTM,
  toUSNG,
  latBand,
  utmZone,
  wrapLon,
  formatPosition,
} from './coords'

describe('parseCoord', () => {
  it('reads plain decimal degrees', () => {
    expect(parseCoord('27.98785', 'lat')).toBeCloseTo(27.98785, 6)
    expect(parseCoord('-82.44712', 'lon')).toBeCloseTo(-82.44712, 6)
  })

  it('reads DMS with a hemisphere', () => {
    expect(parseCoord(`27° 59' 16.3" N`, 'lat')).toBeCloseTo(27.987861, 5)
    expect(parseCoord(`82° 26' 49.6" W`, 'lon')).toBeCloseTo(-82.447111, 5)
  })

  it('reads degrees decimal minutes', () => {
    expect(parseCoord(`27° 59.272' N`, 'lat')).toBeCloseTo(27.987867, 5)
    expect(parseCoord(`82° 26.827' W`, 'lon')).toBeCloseTo(-82.447117, 5)
  })

  it('reads the ways a position is written down, and nothing is lost', () => {
    // 27 + 59/60 + 16.3/3600 = 27.987861; 82 + 26.827/60 = 82.447117.
    for (const t of [`27\u00ba59\u203216.3\u2033N`, '27:59:16.3 N', '27-59-16.3 N', 'N 27 59 16.3', `27° 59' 16.3'' north`, '27 59 16.3']) {
      expect(parseCoord(t, 'lat'), t).toBeCloseTo(27.987861, 6)
    }
    for (const t of ['82 26.827 W', 'W82°26.827', '-82 26.827', '\u221282 26.827', '\u201382 26.827', '82 26.827 west']) {
      expect(parseCoord(t, 'lon'), t).toBeCloseTo(-82.447117, 6)
    }
    expect(parseCoord('.5', 'lat')).toBe(0.5)
    expect(parseCoord('27.', 'lat')).toBe(27)
    expect(Object.is(parseCoord('0 S', 'lat'), 0)).toBe(true)
  })

  it.each([
    ['a comma is a decimal mark to one reader and a separator to another', '29,42', 'lat'],
    ['a comma with many decimals too', '27,98785', 'lat'],
    ['two letters that disagree', '27 30 N S', 'lat'],
    ['seconds written with an s, which is also South', '27d30m16s N', 'lat'],
    ['a letter of the other axis after the right one', '95 0.96 W N', 'lon'],
    ['a whole position in one box', '29.7 N 95.0 W', 'lon'],
    ['a letter in the middle', '27 N 30', 'lat'],
    ['a second half for the other axis', '27N 30W', 'lat'],
    ['a plus or minus beside a letter', '+27 N', 'lat'],
    ['two signs', '-27 -30', 'lat'],
    ['a sign behind the number', '27.5-', 'lat'],
    ['a dash with spaces round it', '27 - 30', 'lat'],
    ['minutes without degrees', `42'`, 'lat'],
    ['words beside it', '27.5 ft', 'lat'],
    ['a number of a computer', '1e1', 'lon'],
    ['degrees and minutes run together', '2942.245', 'lat'],
    ['degrees and minutes run together, short', '0942.2', 'lon'],
    ['two decimal points', '29.3.5', 'lat'],
    ['decimals before the seconds', '29 42.2 14', 'lat'],
    ['a sentence with one number in it', 'about 27', 'lat'],
  ] as const)('refuses %s: "%s"', (_, text, axis) => {
    expect(parseCoord(text, axis)).toBeNaN()
  })

  it('rejects a hemisphere from the wrong axis', () => {
    expect(parseCoord('27 N', 'lon')).toBeNaN()
    expect(parseCoord('82 W', 'lat')).toBeNaN()
  })

  it('rejects a minus sign that contradicts the hemisphere', () => {
    expect(parseCoord('-27 N', 'lat')).toBeNaN()
  })

  it('rejects impossible minutes and seconds', () => {
    expect(parseCoord('27 75 00', 'lat')).toBeNaN()
    expect(parseCoord('27 30 90', 'lat')).toBeNaN()
  })

  it('rejects a fractional degree when minutes follow', () => {
    expect(parseCoord('27.5 30', 'lat')).toBeNaN()
  })

  it('enforces axis limits', () => {
    expect(parseCoord('91', 'lat')).toBeNaN()
    expect(parseCoord('181', 'lon')).toBeNaN()
    expect(parseCoord('90', 'lat')).toBe(90)
    expect(parseCoord('180', 'lon')).toBe(180)
  })

  it('returns NaN for empty and junk input', () => {
    expect(parseCoord('', 'lat')).toBeNaN()
    expect(parseCoord('   ', 'lat')).toBeNaN()
    expect(parseCoord('north a bit', 'lat')).toBeNaN()
    expect(parseCoord(null, 'lat')).toBeNaN()
    expect(parseCoord('1 2 3 4', 'lat')).toBeNaN()
  })
})

describe('formatting', () => {
  it('round-trips DD through DMS', () => {
    const dd = 27.98785
    expect(parseCoord(toDMS(dd, 'lat'), 'lat')).toBeCloseTo(dd, 4)
  })

  it('round-trips DD through DDM', () => {
    const dd = -82.44712
    expect(parseCoord(toDDM(dd, 'lon'), 'lon')).toBeCloseTo(dd, 5)
  })

  it('carries rounded seconds into the next minute', () => {
    // 27° 59' 59.99" rounds to 60.0" — it must render as 28° 00' 00.0".
    const dd = 27 + 59 / 60 + 59.99 / 3600
    expect(toDMS(dd, 'lat')).toBe(`28° 0' 0.0" N`)
  })

  it('carries rounded minutes into the next degree', () => {
    const dd = 27 + 59.9999 / 60
    expect(toDDM(dd, 'lat')).toBe(`28° 0.000' N`)
  })

  it('picks the right hemisphere letters', () => {
    expect(toDMS(10, 'lat')).toContain('N')
    expect(toDMS(-10, 'lat')).toContain('S')
    expect(toDDM(10, 'lon')).toContain('E')
    expect(toDDM(-10, 'lon')).toContain('W')
  })

  it('returns empty for non-finite input', () => {
    expect(toDD(Number.NaN)).toBe('')
    expect(toDMS(Number.NaN, 'lat')).toBe('')
    expect(toDDM(Number.NaN, 'lon')).toBe('')
  })
})

describe('UTM', () => {
  it('projects a known Tampa coordinate', () => {
    // 27.98785 N, 82.44712 W falls in zone 17R.
    const utm = toUTM(27.98785, -82.44712)
    const [zone, easting, northing] = utm.split(' ')
    expect(zone).toBe('17R')
    expect(Number(easting)).toBeGreaterThan(350000)
    expect(Number(easting)).toBeLessThan(360000)
    expect(Number(northing)).toBeGreaterThan(3090000)
    expect(Number(northing)).toBeLessThan(3100000)
  })

  it('adds the southern hemisphere false northing', () => {
    const north = Number(toUTM(-33.8688, 151.2093).split(' ')[2])
    expect(north).toBeGreaterThan(6000000)
  })

  it('widens zone 32V for south-west Norway', () => {
    expect(utmZone(60, 5)).toBe(32)
    expect(latBand(60)).toBe('V')
  })

  it('applies the Svalbard zone exceptions', () => {
    expect(latBand(78)).toBe('X')
    expect(utmZone(78, 5)).toBe(31)
    expect(utmZone(78, 15)).toBe(33)
    expect(utmZone(78, 25)).toBe(35)
    expect(utmZone(78, 35)).toBe(37)
  })

  it('is undefined outside the UTM domain', () => {
    expect(toUTM(85, 0)).toBe('')
    expect(toUTM(-81, 0)).toBe('')
    expect(latBand(90)).toBe('')
  })

  it('never uses the excluded band letters I and O', () => {
    for (let lat = -80; lat <= 84; lat += 1) {
      expect(latBand(lat)).not.toBe('I')
      expect(latBand(lat)).not.toBe('O')
    }
  })
})

describe('wrapLon', () => {
  it('normalises into [-180, 180)', () => {
    expect(wrapLon(180)).toBe(-180)
    expect(wrapLon(190)).toBe(-170)
    expect(wrapLon(-190)).toBe(170)
    expect(wrapLon(0)).toBe(0)
  })
})

describe('formatPosition', () => {
  it('writes both axes in the style asked for', () => {
    expect(formatPosition(29.3005, -94.82, 'dd')).toBe('29.300500, -94.820000')
    expect(formatPosition(29.3005, -94.82, 'ddm')).toBe("29° 18.030' N  94° 49.200' W")
    expect(formatPosition(29.3005, -94.82, 'dms')).toBe('29° 18\' 1.8" N  94° 49\' 12.0" W')
  })

  it('defaults to DDM, which is what a chart and a radio both use', () => {
    expect(formatPosition(29.3005, -94.82)).toBe(formatPosition(29.3005, -94.82, 'ddm'))
  })

  /*
   * A position that is not one prints nothing at all. The alternative is
   * "NaN° NaN' N", which reads as a position with a fault in it rather than
   * as no position — and on this screen the difference matters.
   */
  it('gives back nothing for a position that is not one', () => {
    expect(formatPosition(Number.NaN, -94.82)).toBe('')
    expect(formatPosition(29.3, Number.NaN)).toBe('')
    expect(formatPosition(Number.POSITIVE_INFINITY, 0)).toBe('')
  })

  it('carries the rounding the same way the single-axis formatters do', () => {
    // 29.99999° is 59' 59.996", which must carry rather than print 60.
    expect(formatPosition(29.99999, -94, 'dms')).toBe('30° 0\' 0.0" N  94° 0\' 0.0" W')
  })
})

describe('USNG', () => {
  it('matches the published Washington Monument reference', () => {
    // FGDC's own USNG example: 18S UJ 23487 06483. The input is rounded to
    // five decimals, so allow a few metres either way.
    const [gzd, sq, e, n] = toUSNG(38.88948, -77.0352).split(' ')
    expect(gzd).toBe('18S')
    expect(sq).toBe('UJ')
    expect(Math.abs(Number(e) - 23487)).toBeLessThan(10)
    expect(Math.abs(Number(n) - 6483)).toBeLessThan(10)
  })

  it('agrees with UTM on zone and digits', () => {
    const [zone, east, north] = toUTM(27.98785, -82.44712).split(' ')
    const [gzd, sq, e, n] = toUSNG(27.98785, -82.44712).split(' ')
    expect(gzd).toBe(zone)
    expect(sq).toBe('LL')
    expect(Math.abs(Number(e) - (Number(east) % 100000))).toBeLessThanOrEqual(1)
    expect(Math.abs(Number(n) - (Number(north) % 100000))).toBeLessThanOrEqual(1)
  })

  it('uses the southern hemisphere and even-zone row offset', () => {
    expect(toUSNG(-33.8568, 151.2153).startsWith('56H LH ')).toBe(true)
  })

  it('truncates rather than rounds, and pads to the precision', () => {
    expect(toUSNG(38.88948, -77.0352, 4)).toBe('18S UJ 2348 0648')
    expect(toUSNG(38.88948, -77.0352, 1)).toBe('18S UJ 2 0')
    expect(toUSNG(38.88948, -77.0352)).toMatch(/^18S UJ \d{5} \d{5}$/)
  })

  it('never uses I or O as a square letter', () => {
    for (let lat = -79; lat <= 83; lat += 3.7)
      for (let lon = -179; lon <= 179; lon += 4.3)
        expect(toUSNG(lat, lon).split(' ')[1]).not.toMatch(/[IO]/)
  })

  it('is undefined outside the UTM domain', () => {
    expect(toUSNG(85, 0)).toBe('')
    expect(toUSNG(Number.NaN, 0)).toBe('')
  })
})
