process.env.TZ = 'America/Chicago'

import { expect, it } from 'vitest'
import { cluePhotos, photoPage, stripLines, waypointPhotos, wrap } from './photoExport'
import type { SarRecord, Waypoint } from './types'

const w = {
  id: 'w', name: 'Red bag', lat: 29.3412, lon: -94.7253, note: 'Strap torn.\n\nHanded to the harbour police.', photos: ['a.jpg', 'b.jpg'],
  created_at: '2026-12-28T18:05:30.000Z',
} as unknown as Waypoint

it('the strip says what, where and when, by hand', () => {
  const [one, two] = waypointPhotos(w)
  // 0.3412 x 60 = 20.472; 0.7253 x 60 = 43.518. Central time is six hours behind.
  expect(stripLines(one, 'ddm')).toEqual([
    'Red bag, photo 1 of 2',
    expect.stringMatching(/^Position: 29° 20\.472' N\s+94° 43\.518' W \(29\.3412\d*, -94\.7253\d*\) WGS.84$/),
    expect.stringMatching(/^Recorded: 2026-12-28 18:05 UTC \(Dec 28, 2026, 12:05.PM on this phone\)$/),
    'Note: Strap torn.',
    'Handed to the harbour police.',
    'Position and time are those of the waypoint, not read from the photo. Saved from RescueGPS NavMate.',
  ])
  expect(stripLines(two, 'dd').slice(0, 2)).toEqual(['Red bag, photo 2 of 2', expect.stringMatching(/^Position: 29\.3412\d*, -94\.7253\d* WGS.84$/)])
})

it("a clue's photo says how its position is known, and never makes one up", () => {
  const clue = (over: object, payload: object = {}) =>
    ({ kind: 'clue', lat: 29.3412, lon: -94.7253, recorded_at: '2026-12-28T18:05:30.000Z', note: '', payload: { clue_type: 'clothing', photo_path: 'c.jpg', ...payload }, ...over }) as unknown as SarRecord
  const place = (c: SarRecord) => stripLines(cluePhotos(c)[0], 'dd')[1]
  expect(place(clue({}, { position_source: 'gps', accuracy_m: 6.4 }))).toMatch(/WGS.84\. GPS, within 6 m$/)
  expect(place(clue({}, { position_source: 'map' }))).toMatch(/WGS.84\. Position is an estimate, chosen on the map$/)
  expect(place(clue({}))).toMatch(/WGS.84$/)
  expect(place(clue({ lat: null, lon: null }))).toBe('No position was recorded')
  expect(stripLines(cluePhotos(clue({}))[0], 'dd').at(-1)).toContain('those of the clue')
  expect(cluePhotos(clue({}, { photo_path: null }))).toEqual([])
  expect(cluePhotos(clue({ kind: 'lkp' }))).toEqual([])
})

it('no line runs off the picture', () => {
  const measure = (s: string) => s.length
  expect(wrap(['one two three', 'abcdefghij kl', ''], 7, measure)).toEqual(['one two', 'three', 'abcdefg', 'hij kl', ''])
})

it('all of them in one page, and it says how many are missing', () => {
  const page = photoPage([{ jpeg: 'QUJD', lines: ['Bag "A" <1>', 'here'] }], '1 more could not be fetched and is not here.')
  expect(page).toContain('<img alt="Bag &quot;A&quot; &lt;1&gt;. here" src="data:image/jpeg;base64,QUJD">')
  expect(page).toContain('1 photo. 1 more could not be fetched and is not here.')
  expect(page).not.toMatch(/https?:/)
})
