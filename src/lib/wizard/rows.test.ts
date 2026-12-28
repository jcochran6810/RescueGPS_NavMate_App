/**
 * The new-incident wizard saves exactly what RescueGPS's wizard saves.
 *
 * wizardContract.fixtures.json is written by RescueGPS from its real save
 * path (frontend/src/__tests__/wizardContract.test.js) and copied here by its
 * frontend/scripts/sync-wizard-contract.sh. Every case's answers go through
 * this app's copy (rows.ts, answers.ts) and must give the same incidents row,
 * the same victims rows and the same list of what is still missing.
 */
process.env.TZ = 'UTC'

import { describe, expect, it } from 'vitest'
import fixtures from './wizardContract.fixtures.json'
import schema from './wizardSchema.json'
import { wizardRowsFromAnswers, type Answers } from './rows'
import { initialAnswers, missingAnswers, stepsFor, withPosition, withFixNote, withTypedPosition, typedPosition, fieldsFor } from './answers'
import { EMPTY_BOXES, readBoxes } from '@/lib/coordBoxes'

type Case = (typeof fixtures.cases)[number]

describe('wizard contract (RescueGPS fixtures)', () => {
  it('is the schema version the fixtures were written for', () => {
    expect(fixtures.version).toBe(schema.version)
    expect(fixtures.cases.length).toBeGreaterThan(5)
  })

  for (const c of fixtures.cases as Case[]) {
    it(`${c.id}: the same incidents row, victims rows and missing answers`, () => {
      const rows = wizardRowsFromAnswers(c.answers as Answers, c.keys)
      expect(rows.incident).toEqual(c.incident)
      expect(rows.victims).toEqual(c.victims)
      expect(missingAnswers(c.answers as Answers)).toEqual(c.missing)
    })
  }
})

describe('the wizard on this phone', () => {
  it('starts with every answer the schema asks, empty', () => {
    const a = initialAnswers()
    for (const t of schema.incidentTypes) {
      for (const s of stepsFor(t.id)) {
        for (const f of fieldsFor(s.id)) {
          for (const k of [f.lat, f.lng, f.date, f.hour, f.minute, f.estimate].filter(Boolean) as string[]) {
            expect(k in a, `${s.id}.${k}`).toBe(true)
          }
          if (!['position', 'dateparts', 'victims', 'password'].includes(f.kind)) expect(f.key in a, `${s.id}.${f.key}`).toBe(true)
        }
      }
    }
  })

  it('a GPS position is stored the way command\'s map picker stores it', () => {
    const field = fieldsFor('position').find((f) => f.kind === 'position')!
    const a = withPosition(initialAnswers(), field, 29.70353829, -95.0162608)
    expect(a).toMatchObject({
      lkpLat: 29.703538, lkpLng: -95.016261, coordinateFormat: 'DD',
      lkpLatDeg: '29.703538', lkpLatDir: 'N', lkpLngDeg: '95.016261', lkpLngDir: 'W',
    })
    const rows = wizardRowsFromAnswers({ ...a, incidentType: 'missing_person_piw' }, { incidentNumber: 'INC-1', clientId: 'c' })
    expect(rows.incident.lkp_lat).toBe(29.703538)
    expect(rows.incident.lkp_lng).toBe(-95.016261)
  })

  it('a longitude typed key by key arrives as typed, and is not a position until it is finished', () => {
    const rowOf = (x: ReturnType<typeof initialAnswers>) => wizardRowsFromAnswers(x, { incidentNumber: 'INC-1', clientId: 'c' }).incident
    for (const field of fieldsFor('position').filter((f) => f.kind === 'position').concat(
      { key: 'departure', label: '', kind: 'position', lat: 'departureLat', lng: 'departureLng' },
    )) {
      let a: ReturnType<typeof initialAnswers> = { ...initialAnswers(), incidentType: 'missing_person_piw' }
      const lat = readBoxes({ ...EMPTY_BOXES, a: '29.3052' }, 'lat', 'dd')
      let typed = ''
      for (const key of '-94.8123') {
        typed += key
        a = withTypedPosition(a, field, { lat, lon: readBoxes({ ...EMPTY_BOXES, a: typed }, 'lon', 'dd') })
      }
      expect(typedPosition(a, field)).toEqual({ lat: 29.3052, lon: -94.8123 })
      if (field.lat === 'lkpLat') expect([rowOf(a).lkp_lat, rowOf(a).lkp_lng]).toEqual([29.3052, -94.8123])
      // One key too many: no position at all, never the last number that parsed.
      a = withTypedPosition(a, field, { lat, lon: readBoxes({ ...EMPTY_BOXES, a: typed + '-' }, 'lon', 'dd') })
      a = withTypedPosition(a, field, { lat, lon: readBoxes({ ...EMPTY_BOXES, a: '-948123' }, 'lon', 'dd') })
      expect(typedPosition(a, field)).toEqual({ lat: NaN, lon: NaN })
      if (field.lat === 'lkpLat') expect([rowOf(a).lkp_lat, rowOf(a).lkp_lng]).toEqual([null, null])
    }
  })

  it('a rough phone fix reaches command with its accuracy, until the position is typed over', () => {
    const base = { ...initialAnswers(), incidentType: 'missing_person_piw', positionKnown: false, areaDescription: 'North of the jetty\n' }
    const details = (x: Answers) => wizardRowsFromAnswers(x, { incidentNumber: 'INC-1', clientId: 'c' }).incident.details as Answers
    const rough = withFixNote(withFixNote(base, 'Rough GPS: within 900 m'), 'Rough GPS: within 1800 m')
    expect(details(rough).areaDescription).toBe('North of the jetty\nPosition from a phone. Rough GPS: within 1800 m')
    expect(details(withFixNote(rough, '')).areaDescription).toBe('North of the jetty')
    // Nothing to take out: the crew's own words are left as they are being typed.
    expect(withFixNote(base, '')).toBe(base)
  })

  it('never sends a number no place on earth has', () => {
    const base = { ...initialAnswers(), incidentType: 'missing_person_piw' }
    for (const bad of [
      { lkpLat: '29', lkpLng: '9448.7' },
      { lkpLatDeg: '29', lkpLngDeg: '948123' },
      { lkpLat: '29.3', lkpLng: '' },
    ]) {
      const { incident } = wizardRowsFromAnswers({ ...base, ...bad }, { incidentNumber: 'INC-1', clientId: 'c' })
      expect([incident.lkp_lat, incident.lkp_lng]).toEqual([null, null])
    }
  })

  it('opens with only a type: nothing invented, everything required listed as missing', () => {
    const a = { ...initialAnswers(), incidentType: 'missing_person_piw', victims: [] }
    const rows = wizardRowsFromAnswers(a, { incidentNumber: 'INC-1', clientId: 'c' })
    expect(rows.incident.lkp_lat).toBeNull()
    expect(rows.incident.incident_time).toBeNull()
    expect(rows.victims).toEqual([])
    expect(missingAnswers(a).map((m) => m.key)).toEqual(
      expect.arrayContaining(['positionKnown', 'positionSource', 'activity', 'incidentTime', 'lastSeenTime']),
    )
  })
})
