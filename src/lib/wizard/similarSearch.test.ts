/**
 * "A similar search was just opened": the cases are written by hand by
 * RescueGPS (similarSearch.fixtures.json, byte for byte), and both apps give
 * the same answer and the same line to each.
 */
import { describe, expect, it } from 'vitest'
import type { Incident } from '@/lib/types'
import fixtures from './similarSearch.fixtures.json'
import { asCompared, draftAsCompared, everySimilar } from './similar'
import { similarLine, similarSearch, type ComparedSearch, type SimilarFound } from './similarSearch.js'
import { emptyStart, pickKind, setPlace, setRadius, setTime } from './start'

interface Case {
  id: string
  why: string
  mine: ComparedSearch
  others: ComparedSearch[]
  notTheSame: string[]
  told: string[]
  expect: (SimilarFound & { line: string }) | null
}
const NOW = Date.parse(fixtures.now)

describe('the shared cases', () => {
  it('are all there', () => {
    expect(fixtures.version).toBe(1)
    expect(fixtures.cases.length).toBeGreaterThan(40)
  })
  for (const c of fixtures.cases as Case[]) {
    it(`${c.id}: ${c.why}`, () => {
      const found = similarSearch(c.mine, c.others, NOW, { notTheSame: c.notTheSame, told: c.told })
      expect(found && { ...found, line: similarLine(found) }).toEqual(c.expect)
    })
  }
})

describe('what this phone compares', () => {
  const at = '2026-12-31T11:56:00.000Z'
  const incident = (over: Partial<Incident> = {}): Incident => ({
    id: 'other', client_id: 'other', team_id: 't', incident_number: 'INC-1', incident_type: 'missing_person_piw', incident_name: '', urgency_level: null, status: 'active',
    lkp_lat: 29.36, lkp_lng: -94.72, lkp_time: at, lkp_source: null, incident_time: null, time_last_alive: null, summary: '', created_by: 'mate', created_at: at, updated_at: at, ...over,
  })
  const draft = () => setPlace(pickKind(emptyStart('mine', 'p'), 'missing_person_piw'), { lat: 29.34, lon: -94.72 }, { way: 'gps', accuracyM: 8 })

  it('a search and the one somebody is starting', () => {
    expect(similarLine(similarSearch(draftAsCompared(draft()), [asCompared(incident())], NOW))).toBe('A search for a person in the water was opened 4 min ago, 1.2 nm from yours.')
    // The one these very answers became, sent before the phone heard back.
    expect(similarSearch(draftAsCompared(draft()), [asCompared(incident({ id: 'mine', client_id: 'mine' }))], NOW)).toBeNull()
  })

  it('counts a circle on both sides, and not one the position was moved out of', () => {
    const far = { lkp_lat: 29.44 } // 6.0 nm
    const wide = setRadius(draft(), 1)
    const circled = (over: object = {}) => incident({ ...far, more: { details: { positionRadiusNm: 1, ...over } } })
    expect(similarSearch(draftAsCompared(wide), [asCompared(circled())], NOW)?.distanceNm).toBe(6)
    expect(similarSearch(draftAsCompared(draft()), [asCompared(circled())], NOW)).toBeNull()
    // Its box is around where it was before: the circle says nothing about the new position.
    const moved = circled({ areaBounds: { north: 29.6, south: 29.56, east: -94.7, west: -94.74 } })
    expect(similarSearch(draftAsCompared(wide), [asCompared(moved)], NOW)).toBeNull()
    // An area without a circle, from an older version: from its middle to its corner, 4.4 nm here.
    const box = { lkp_lat: 29.44, more: { details: { areaBounds: { north: 29.49, south: 29.39, east: -94.66, west: -94.78 } } } }
    expect(asCompared(incident(box)).radiusNm).toBeCloseTo(4.35, 1)
    expect(similarSearch(draftAsCompared(draft()), [asCompared(incident(box))], NOW)?.distanceNm).toBe(6)
    expect(asCompared(incident({ ...box, lkp_lat: 29.45 })).radiusNm).toBeNull()
    // "Exact" is no circle.
    expect(draftAsCompared(setRadius(draft(), 0)).radiusNm).toBeNull()
  })

  it("an exercise is known by its name, and the old word for a person in the water is one", () => {
    expect(similarSearch(draftAsCompared(draft()), [asCompared(incident({ incident_name: 'EXERCISE: Person in water' }))], NOW)).toBeNull()
    expect(similarSearch(asCompared(incident({ id: 'x', client_id: 'x', incident_name: 'EXERCISE: A' })), [asCompared(incident({ incident_name: 'EXERCISE: B' }))], NOW)?.id).toBe('other')
    expect(asCompared(incident({ incident_type: 'piw' })).type).toBe('missing_person_piw')
  })

  it('no place is no place, not the middle of the ocean', () => {
    const nowhere = asCompared(incident({ lkp_lat: null, lkp_lng: null }))
    expect([nowhere.lat, nowhere.lng]).toEqual([null, null])
    const d = setTime(pickKind(emptyStart('mine', 'p'), 'missing_vessel'), NOW, false)
    expect(draftAsCompared(d)).toMatchObject({ lat: null, lng: null, radiusNm: null, openedAt: null, type: 'missing_vessel' })
    expect(draftAsCompared(emptyStart('mine', 'p')).type).toBeNull()
  })

  it('names all of them in the order they are said', () => {
    const others = [incident({ id: 'b', client_id: 'b', lkp_lat: 29.39 }), incident({ id: 'a', client_id: 'a' }), incident({ id: 'c', client_id: 'c', status: 'closed' })].map(asCompared)
    expect(everySimilar(draftAsCompared(draft()), others, NOW, { notTheSame: [], told: [] })).toEqual(['a', 'b'])
  })
})
