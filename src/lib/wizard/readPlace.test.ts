import { describe, expect, it } from 'vitest'
import { onlyOldWords, readPlace } from './readPlace'

/** Worked out by hand: 20.5 / 60 = 0.3416667; 42.6 / 60 = 0.71; 20.472 / 60 = 0.3412; 42.630 / 60 = 0.7105. */
const NEAR = { lat: 29.3416667, lon: -94.71 }
const CHART = { lat: 29.3412, lon: -94.7105 }

describe('a phone with an older browser', () => {
  it('no file of the app uses a lookbehind: one is enough for a blank page on iOS 16.3 and older', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|js|json)$/.test(f) && !/\.test\./.test(f))
    expect(files.length).toBeGreaterThan(100)
    const sign = new RegExp(String.raw`\(\?<[=!]`)
    expect(files.filter((f) => sign.test(readFileSync(`src/${f}`, 'utf8')))).toEqual([])
  })
  it('a word that ends in N or S is not part of a position', () => {
    expect(readPlace('sans 29 20.5 W094 42.6').place).toBeNull()
    expect(readPlace('wind SW 20').problem).toBeNull()
  })
})

describe('a position in pasted text', () => {
  it('is read in every way crews write one', () => {
    for (const [text, at] of [
      ['29 20.5 N 94 42.6 W', NEAR],
      ['N29 20.472 W094 42.630', CHART],
      ['N 29°20.472\u2019, W 094°42.630\u2019', CHART],
      ['29-20.5N 094-42.6W', NEAR],
      ['29\u201320.5N / 094\u201342.6W', NEAR],
      // 28.32" = 0.472'; 37.8" = 0.63'.
      ['29°20\'28.32"N 94°42\'37.8"W', CHART],
      ['29:20:28.32 N, 94:42:37.8 W', CHART],
      ['29.3412, -94.7105', CHART],
      ['29.3412 -94.7105', CHART],
      ['29.3412N 94.7105W', CHART],
      ['https://maps.example.test/?q=29.3412,-94.7105&z=12', CHART],
      ['MAYDAY relay, man overboard near 29 20.5 N 94 42.6 W. He is 45', NEAR],
    ] as const) {
      const r = readPlace(text)
      expect(r.place?.lat, text).toBeCloseTo(at.lat, 6)
      expect(r.place?.lon, text).toBeCloseTo(at.lon, 6)
      expect(r.problem, text).toBeNull()
    }
  })

  it('keeps the other words, without the position', () => {
    expect(readPlace('Off the north jetty, 29 20.5 N 94 42.6 W, by the red buoy').words).toBe('Off the north jetty, by the red buoy')
    expect(readPlace('29 20.5 N 94 42.6 W').words).toBe('')
  })

  it('words alone are words, with nothing wrong about them', () => {
    expect(readPlace(' North of the jetty, 2 miles out ')).toEqual({ place: null, words: 'North of the jetty, 2 miles out', problem: null })
    expect(readPlace('Wind 12.5 gusting 18.0, seas 3 ft').problem).toBeNull()
  })

  it('never guesses: a loose number, half a position or two places give none, and say so', () => {
    for (const text of [
      // 7 could be the degrees.
      'Unit 7 29 20.5 N 94 42.6 W',
      '19:40 29 20.5 N 94 42.6 W',
      // N 64 42.6 W 45 is a place too.
      '29 20.5 N 64 42.6 W 45 years old',
      '29 20.5 N',
      '29 75.0 N 94 42.6 W',
      '29.3412, 194.7105',
      '29 20.5 N 94 42.6 W or 29 25.0 N 94 40.0 W',
      '29 20.5 W 94 42.6 N',
      '292030N 0944236W',
      // The letter says west (or south), the numbers alone say east (or north).
      '27.5512, 82.6012 W',
      '27.5512 82.6012W',
      '27.5512, 82.6012 West',
      '27.5512, 82.6012, W',
      'N27.5512, 82.6012',
      'S 33.8512, 151.2012',
      'lat 27.5512, 82.6012 W of the bridge',
      // One decimal is 6 miles, and these are two places.
      '29.2, -94.6 or 29.3, -94.7',
      // Whole degrees are 60 miles.
      '29 N 94 W',
    ]) {
      const r = readPlace(text)
      expect(r.place, text).toBeNull()
      expect(r.problem, text).toMatch(/Type (it|the right one) in the boxes/)
      expect(r.words, text).toBe(text)
    }
  })
})

describe('words that stood in the box before the position', () => {
  it('are old as long as nothing was added to them', () => {
    expect(onlyOldWords('off the north jetty', 'off the north jetty')).toBe(true)
    // Pasted behind them.
    expect(onlyOldWords(readPlace('off the north jetty, 29 20.5 N 94 42.6 W').words, 'off the north jetty')).toBe(true)
    expect(onlyOldWords(readPlace('off the north jetty near the red buoy 29 20.5 N 94 42.6 W').words, 'off the north jetty')).toBe(false)
    expect(onlyOldWords('the fuel dock', 'off the north jetty')).toBe(false)
    // Nothing stood there.
    expect(onlyOldWords('', '')).toBe(false)
  })
})
