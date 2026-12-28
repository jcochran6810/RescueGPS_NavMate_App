import { describe, it, expect } from 'vitest'
import { EMPTY_BOXES, explodeCoord, hasText, hemispheresAt, needsHemisphere, readBoxes, whyNotRead, type Boxes } from './coordBoxes'
import { accuracyNote, farAwayNM, fixErrorNM, fixQuality, oddPosition, withAccuracy } from './positionCheck'
import type { CoordFormat } from '@/store/useCoordFormat'
import type { Axis } from './coords'

/** Types into the boxes one key at a time, the way a thumb does. */
function typeIn(format: CoordFormat, axis: Axis, keys: Partial<Boxes>, start: Boxes = EMPTY_BOXES) {
  let b = start
  const seen: number[] = []
  for (const box of ['a', 'b', 'c'] as const) {
    for (const key of keys[box] ?? '') {
      b = { ...b, [box]: b[box] + key }
      seen.push(readBoxes(b, axis, format))
    }
  }
  if (keys.hemi) {
    b = { ...b, hemi: keys.hemi }
    seen.push(readBoxes(b, axis, format))
  }
  return { boxes: b, value: readBoxes(b, axis, format), seen }
}

describe('typing a position', () => {
  it('no E/W pressed is not a position, and never means East', () => {
    // 94 degrees 48.7 minutes, read off a radio in Galveston.
    const r = typeIn('ddm', 'lon', { a: '94', b: '48.7' })
    expect(r.value).toBeNaN()
    expect(r.seen.every(Number.isNaN)).toBe(true)
    expect(needsHemisphere(r.boxes, 'ddm')).toBe(true)
    // West pressed: 94 + 48.7 / 60 = 94.811667, negative.
    expect(typeIn('ddm', 'lon', { a: '94', b: '48.7', hemi: 'W' }).value).toBeCloseTo(-94.811667, 6)
    expect(typeIn('dms', 'lat', { a: '29', b: '18', c: '18' }).value).toBeNaN()
  })

  it('starts on the side of the world this phone is on', () => {
    const near = hemispheresAt({ lat: 29.3, lon: -94.8 })!
    expect(near).toEqual({ lat: 'N', lon: 'W' })
    const r = typeIn('ddm', 'lon', { a: '94', b: '48.7' }, { ...EMPTY_BOXES, hemi: near.lon })
    expect(r.value).toBeCloseTo(-94.811667, 6)
    expect(hemispheresAt({ lat: -33.9, lon: 151.2 })).toEqual({ lat: 'S', lon: 'E' })
    expect(hemispheresAt(null)).toBeNull()
  })

  it('a blank position fills no boxes and presses no buttons', () => {
    for (const f of ['dd', 'ddm', 'dms'] as const) expect(explodeCoord(NaN, 'lon', f)).toEqual(EMPTY_BOXES)
    expect(hasText(EMPTY_BOXES, 'ddm')).toBe(false)
    expect(hasText({ ...EMPTY_BOXES, hemi: 'W' }, 'ddm')).toBe(false)
  })

  it('one number a box, none left out in the middle, and never half a position', () => {
    const b = (a: string, m: string, c = '', hemi = 'W'): Boxes => ({ a, b: m, c, hemi })
    // 94 + 48/60 + 42/3600 = 94.811667.
    expect(readBoxes(b('94', '48', '42'), 'lon', 'dms')).toBeCloseTo(-94.811667, 6)
    // Seconds with no minutes would be read as 42 minutes, 47 NM away.
    expect(readBoxes(b('94', '', '42'), 'lon', 'dms')).toBeNaN()
    expect(readBoxes(b('94 48', '42'), 'lon', 'ddm')).toBeNaN()
    expect(readBoxes(b('94', ''), 'lon', 'ddm')).toBeNaN()
    expect(readBoxes(b('94', '48'), 'lon', 'dms')).toBeNaN()
    // Decimals say there is nothing smaller to come.
    expect(readBoxes(b('94.8117', ''), 'lon', 'ddm')).toBeCloseTo(-94.8117, 9)
    expect(readBoxes(b('94', '48.7'), 'lon', 'dms')).toBeCloseTo(-94.811667, 6)
    // A phone whose number keys have only a comma.
    expect(readBoxes(b('94', '48,7'), 'lon', 'ddm')).toBeCloseTo(-94.811667, 6)
    expect(readBoxes(b('94', '48,7,1'), 'lon', 'ddm')).toBeNaN()
  })

  it('says what is wrong with it', () => {
    const b = (a: string, m = '', c = '', hemi = 'W'): Boxes => ({ a, b: m, c, hemi })
    expect(whyNotRead(b('94'), 'lon', 'ddm')).toBe('Type the minutes too, 0 if there are none.')
    expect(whyNotRead(b('94', '', '42'), 'lon', 'dms')).toBe('Type the minutes too, 0 if there are none.')
    expect(whyNotRead(b('94'), 'lon', 'dms')).toBe('Type the minutes and the seconds too, 0 if there are none.')
    expect(whyNotRead(b('94', '48.7', '', ''), 'lon', 'ddm')).toBe('Press E or W to finish the longitude.')
    expect(whyNotRead(b('-94,81', '', '', ''), 'lon', 'dd')).toBe('Use a point, not a comma, for the decimals.')
    expect(whyNotRead(b('94', '75'), 'lon', 'ddm')).toBe('This is not a longitude. Check the degrees and minutes.')
  })

  it('still refuses what the strict parser refuses', () => {
    expect(readBoxes({ a: '94', b: '60', c: '', hemi: 'W' }, 'lon', 'ddm')).toBeNaN()
    expect(readBoxes({ a: '181', b: '', c: '', hemi: 'W' }, 'lon', 'ddm')).toBeNaN()
    expect(readBoxes({ a: '94.8 W', b: '', c: '', hemi: 'W' }, 'lon', 'dd')).toBeCloseTo(-94.8, 9)
    expect(readBoxes({ a: '-94.8 W', b: '', c: '', hemi: '' }, 'lon', 'dd')).toBeNaN()
  })
})

describe('a position a long way off', () => {
  const galveston = { lat: 29.3, lon: -94.8 }
  it('is asked about: the same numbers with East for West', () => {
    expect(farAwayNM({ lat: 29.3, lon: 94.8 }, galveston)).toBeGreaterThan(5000)
  })
  it('is not asked about nearby, or when this phone does not know where it is', () => {
    // One degree of latitude is 60 NM.
    expect(farAwayNM({ lat: 32.3, lon: -94.8 }, galveston)).toBeNull()
    expect(farAwayNM({ lat: 33.3, lon: -94.8 }, galveston)).toBeCloseTo(240, 0)
    expect(farAwayNM({ lat: 29.3, lon: 94.8 }, null)).toBeNull()
    expect(farAwayNM({ lat: NaN, lon: NaN }, galveston)).toBeNull()
  })
  it('without a fix, the side of the world this phone was last on is what it is held against', () => {
    const side = hemispheresAt(galveston)
    expect(oddPosition({ lat: 29.3, lon: 94.8 }, null, side, 'dd')).toMatch(/94\.80000 East.*last North and West.*minus sign/)
    expect(oddPosition({ lat: 29.3, lon: 94.8 }, null, side, 'ddm')).toMatch(/^This is 29° 18\.000' North, 94° 48\.000' East\..*last North and West\.$/)
    expect(oddPosition(galveston, null, side, 'dd')).toBeNull()
  })
  it('on a phone that has never known where it is, decimal degrees with no minus sign are asked about', () => {
    expect(oddPosition({ lat: 29.3, lon: 94.8 }, null, null, 'dd')).toMatch(/29\.30000 North, 94\.80000 East.*minus sign/)
    // A minus sign was typed, or E was pressed: the crew has said which side it is.
    expect(oddPosition(galveston, null, null, 'dd')).toBeNull()
    expect(oddPosition({ lat: 29.3, lon: 94.8 }, null, null, 'ddm')).toBeNull()
    expect(oddPosition({ lat: NaN, lon: 94.8 }, null, null, 'dd')).toBeNull()
  })
})

describe('how good a fix is', () => {
  it('a cell tower fix is not a GPS fix: 1800 m is 0.98 NM, not 0.1', () => {
    // 1800 / 1852 = 0.9719, rounded up.
    expect(fixErrorNM(1800)).toBe(0.98)
    expect(fixErrorNM(1852)).toBe(1)
    expect(fixErrorNM(5)).toBe(0.1)
    // Not said, or a receiver's way of saying so: unknown, never the best there is.
    for (const m of [null, 0, -1]) expect(fixErrorNM(m)).toBeNull()
  })
  it('says rough against the crew\'s own limit, and unknown when the phone did not say', () => {
    expect(fixQuality(20, 25)).toBe('good')
    expect(fixQuality(30, 25)).toBe('rough')
    // "Take any" still does not make a mile-wide fix a good one.
    expect(fixQuality(1800, 0)).toBe('rough')
    expect(fixQuality(null, 25)).toBe('unknown')
    expect(accuracyNote(8, 25)).toBe('')
    expect(withAccuracy('Orange buoy', 1800, 25)).toBe('Orange buoy. Rough GPS: within 1800 m')
    expect(withAccuracy('', null)).toBe('GPS accuracy not known')
  })
})
