/**
 * One answer given later writes what the same answer writes in RescueGPS: a
 * place takes what was said about the one before with it, "they went in then"
 * goes along with "then", and an answer taken back is not kept in other words.
 */
import { describe, expect, it } from 'vitest'
import { searchLkp } from '@/lib/searchDatum'
import type { Incident } from '@/lib/types'
import { driftsAs } from '@/lib/victim'
import { fieldOf, optionsOf, sameAnswer } from './answerStates.js'
import { emptyAnswers, fixRadiusNm, incidentAnswers, incidentPatch, numberProblem, personPatch, placeValue, savedValue, withAnswer } from './answers'
import { areaStillHolds, boxAroundCircle, wizardRowsFromAnswers, type Answers } from './rows'
import { emptyStart, pickKind, RADII, radiusOf, savedAnswers, setPlace, setRadius, setWhen, startRows } from './start'

const NOW = Date.parse('2026-10-03T20:00:00Z')
const T = '2026-10-03T19:00:00.000Z'
const row = (a: Partial<Answers>, victims = 0) =>
  wizardRowsFromAnswers({ ...emptyAnswers(), incidentType: 'missing_person_piw', ...a, victims: Array.from({ length: victims }, () => ({ rowId: 'p' })) }, { incidentNumber: 'N', clientId: 'c' }).incident
const change = (a: Partial<Answers>, key: string, value: unknown, about = false, type = 'missing_person_piw') => {
  const before = incidentAnswers({ incident_type: type, ...row({ incidentType: type, ...a }) }, [])
  return incidentPatch(before, withAnswer(before, fieldOf(key, type)!, value, about))
}

describe('a place given later', () => {
  const box = { north: 29.72, south: 29.66, east: -94.9, west: -94.98 }
  it('takes the box and "how sure" of the one before with it, and is the point it says', () => {
    const patch = change({ areaBounds: box, positionKnown: false, confidenceLevel: 'high' }, 'where', { lat: 29.21, lng: -94.21, radiusNm: null, exact: true, words: null })
    expect(patch).toMatchObject({
      lkp_lat: 29.21, lkp_lng: -94.21, lkp_is_exact: true, lkp_confidence: null,
      'details.areaBounds': null, 'details.positionKnown': true, 'details.confidenceLevel': null,
    })
  })
  it('in words only: the position before it is gone too', () => {
    expect(change({ areaBounds: box, positionKnown: false }, 'where', { lat: null, lng: null, radiusNm: null, exact: false, words: 'near the ship channel' }))
      .toMatchObject({ lkp_lat: null, lkp_lng: null, 'details.areaBounds': null, 'details.areaDescription': 'near the ship channel' })
  })
})

describe('when a boat left and is due', () => {
  it('is kept as the moment, so another time zone reads the right clock; the time as it used to be kept still reads', () => {
    const due = savedValue(fieldOf('expectedArrivalTime', 'missing_vessel')!, '2026-10-03T14:00')
    expect(due).toBe(new Date(2026, 9, 3, 14, 0).toISOString())
    expect(sameAnswer(due, '2026-10-03T14:00')).toBe(true)
    expect(savedValue(fieldOf('watercraftName', 'missing_vessel')!, '2026-10-03')).toBe('2026-10-03')
  })
})

describe('a phone fix with a large error', () => {
  it('is a circle that size, never a point, at the start and later', () => {
    expect([null, 8, 185, 186, 400, 1500].map(fixRadiusNm)).toEqual([null, null, null, 0.2, 0.3, 0.9])
    expect(placeValue({ lat: 1, lon: 2, accuracyM: 400 })).toEqual({ lat: 1, lng: 2, radiusNm: 0.3, exact: false, words: null })
    const d = setWhen(setPlace(pickKind(emptyStart('i', 'p'), 'missing_person_piw'), { lat: 29.3, lon: -94.7 }, { way: 'gps', accuracyM: 400, accuracyNote: 'Its own error is 400 m.' }), 'just_now', NOW)
    expect(radiusOf(d)).toBe(0.3)
    const { incident } = startRows(d, 'N', null, NOW)
    expect(incident).toMatchObject({ lkp_is_exact: false, details: { positionRadiusNm: 0.3, positionKnown: false } })
    // The crew knows better.
    expect(startRows(setRadius(d, 2), 'N', null, NOW).incident).toMatchObject({ details: { positionRadiusNm: 2 } })
  })
  it('a good fix is not called exact, and has no circle', () => {
    const d = setPlace(pickKind(emptyStart('i', 'p'), 'missing_person_piw'), { lat: 29.3, lon: -94.7 }, { way: 'gps', accuracyM: 8 })
    expect(savedAnswers(d, NOW)).toMatchObject({ positionKnown: null, positionRadiusNm: null })
  })
  it('how far off can be all that RescueGPS offers', () => {
    expect(RADII).toEqual([0, 1, 2, 5, 10])
  })
})

describe('a circle on the 180 degree line', () => {
  it.each([180, -180])('at %s it is still a circle', (lng) => {
    expect(areaStillHolds({ lkpLat: 0, lkpLng: lng, positionRadiusNm: 2, areaBounds: boxAroundCircle(0, lng, 2) })).toBe(true)
    expect(areaStillHolds({ lkpLat: 0, lkpLng: lng - Math.sign(lng), positionRadiusNm: 2, areaBounds: boxAroundCircle(0, lng, 2) })).toBe(false)
  })
})

describe('a time given later', () => {
  it('"they went in then" goes along with "then"', () => {
    const at = { lkpLat: 29.3, lkpLng: -94.7, lkpTime: T, lkpTimeEstimated: true, incidentTime: T, incidentTimeEstimate: true }
    const earlier = '2026-10-03T17:30:00.000Z'
    expect(change(at, 'when', earlier)).toMatchObject({ lkp_time: earlier, time_last_alive: earlier, incident_time: earlier, incident_time_estimated: false })
    expect(change(at, 'when', null)).toMatchObject({ lkp_time: null, time_last_alive: null, incident_time: null })
    // Went in at another time: that one stays.
    expect(change({ ...at, incidentTime: '2026-10-03T19:30:00.000Z' }, 'when', earlier)).not.toHaveProperty('incident_time')
  })
  it('taken back is not known, and never the time it happened', () => {
    const patch = change({ lkpLat: 29.3, lkpLng: -94.7, lkpTime: T, incidentTime: '2026-10-03T19:30:00.000Z' }, 'when', null)
    expect(patch).toMatchObject({ lkp_time: null, time_last_alive: null, 'details.lkpTimeEstimated': null })
  })
})

describe('an answer about a person', () => {
  const clothing = fieldOf('clothing', 'missing_person_piw')!
  it('"not known" takes the clothes out that would still answer it', () => {
    const now: Answers = { upperClothing: 'tshirt', lowerClothing: 'shorts', upperClothingColor: 'red' }
    expect(personPatch(now, withAnswer(now, clothing, null))).toMatchObject({ upper_clothing: null, lower_clothing: null })
    const warm = optionsOf(clothing).find((o) => o.value === 'warm')!
    expect(withAnswer({ upperClothing: 'wetsuit_top' }, clothing, 'warm')).toMatchObject({ upperClothing: '', ...warm.sets })
  })
  it('a number that cannot be right is said to be wrong', () => {
    const f = (key: string) => fieldOf(key, key === 'speed' ? 'missing_vessel' : 'missing_person_piw')!
    expect(numberProblem(f('age'), '500')).toBe('Type a number from 0 to 120.')
    expect(numberProblem(f('weight'), '0')).toBe('Type a number from 1 to 1000.')
    expect(numberProblem(f('height'), { feet: '5', inches: '13' })).toBe('Type 1 to 8 feet and 0 to 11 inches.')
    for (const [key, value] of [['age', '34'], ['age', 'child'], ['age', null], ['weight', '180'], ['height', { feet: '5', inches: '' }], ['height', null], ['name', '500'], ['speed', '6.5']] as const) {
      expect(numberProblem(f(key), value), key).toBeNull()
    }
  })
})


describe('what the phone works the datum out for', () => {
  const person = (over: Record<string, unknown>) => ({ id: 'p', incident_id: 'i', created_at: T, status: 'missing', ...over })
  it.each([
    ['type_iii', 'person_with_pfd'], ['type_v', 'person_with_pfd'], ['type_i', 'person_sitting'], ['type_ii', 'person_sitting'],
  ])('a life jacket of %s drifts as at command', (life_jacket_type, key) => {
    expect(driftsAs([person({ has_life_jacket: true, life_jacket_type })])).toBe(key)
  })
  it('no jacket is a person without one; a jacket of a type nobody knows, or two people who differ, stay "assumed"', () => {
    expect(driftsAs([person({ has_life_jacket: false, life_jacket_type: 'none' })])).toBe('person_in_water')
    expect(driftsAs([person({ has_life_jacket: true })])).toBeUndefined()
    expect(driftsAs([person({ has_life_jacket: null })])).toBeUndefined()
    expect(driftsAs([])).toBeUndefined()
    const worn = person({ has_life_jacket: true, life_jacket_type: 'type_iii' })
    expect(driftsAs([worn, person({ has_life_jacket: false, life_jacket_type: 'none' })])).toBeUndefined()
    // Picked up: he does not count any more.
    expect(driftsAs([worn, person({ status: 'rescued', has_life_jacket: null })])).toBe('person_with_pfd')
  })
  it('the crew\'s own choice stays, and a boat is not a person', () => {
    const incident = { incident_type: 'missing_person_piw', lkp_lat: 29.3, lkp_lng: -94.7, lkp_time: T, lkp_source: null, incident_time: null } as unknown as Incident
    const lkp = (over: object, i = incident) => searchLkp({ records: [], incident: i, person: 'person_with_pfd', ...over }).lkp
    expect(lkp({})).toMatchObject({ objectKey: 'person_with_pfd', objectAssumed: false })
    expect(lkp({ person: undefined })).toMatchObject({ objectKey: 'person_in_water', objectAssumed: true })
    expect(lkp({ choice: { objectKey: 'person_scuba' } })).toMatchObject({ objectKey: 'person_scuba' })
    expect(lkp({}, { ...incident, incident_type: 'missing_vessel' } as Incident)).toMatchObject({ objectAssumed: true })
  })
})
