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

import { describe, expect, it, vi } from 'vitest'
import { words } from '@/test/screen'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { SummaryStep } from '@/components/IncidentWizard'
import fixtures from './wizardContract.fixtures.json'
import schema from './wizardSchema.json'
import { areaBoundsFromFormData, getCoordinatesFromFormData, wizardRowsFromAnswers, type Answers } from './rows'
import { emptyVictim, initialAnswers, lifeJacketAnswer, withConditions, withLifeJacket, missingAnswers, stepsFor, withPosition, withFixNote, withTypedPosition, typedPosition, fieldsFor } from './answers'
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

  it('a fall from height is "no" only when somebody said no', () => {
    const base: Answers = { ...initialAnswers(), incidentType: 'missing_person_piw' }
    const details = (x: Answers) => wizardRowsFromAnswers(x, { incidentNumber: 'INC-1', clientId: 'c' }).incident.details as Answers
    const summary = (x: Answers) => words(SummaryStep, { answers: x, missing: missingAnswers(x) })
    expect(base.fallFromHeight).toBeNull()
    expect('fallFromHeight' in details(base)).toBe(false)
    // Nor is the water salt because nobody chose.
    expect(details(base).waterType).toBeNull()
    expect(summary(base)).toContain('Did they fall or jump from a height? Not answered')
    for (const [said, shown] of [[true, 'Yes'], [false, 'No']] as const) {
      expect(details({ ...base, fallFromHeight: said }).fallFromHeight).toBe(said)
      expect(summary({ ...base, fallFromHeight: said })).toContain(`Did they fall or jump from a height? ${shown}`)
    }
  })
})

describe('a position in the answers is read the strict way', () => {
  const at = (over: Answers) => getCoordinatesFromFormData({ ...initialAnswers(), ...over })
  const nowhere = { lat: null, lng: null }

  it('the same place in all three formats, by hand', () => {
    // 42.245 min = 42 min 14.7 s; 0.957 min = 57.42 s. 29 + 42.245/60 = 29.7040833; 95 + 0.957/60 = 95.01595.
    for (const p of [
      at({ lkpLatDeg: '29.7040833', lkpLngDeg: '95.01595' }),
      at({ coordinateFormat: 'DDM', lkpLatDegDDM: '29', lkpLatMin: '42.245', lkpLngDegDDM: '95', lkpLngMin: '0.957' }),
      at({ coordinateFormat: 'DMS', lkpLatDegDMS: '29', lkpLatMinDMS: '42', lkpLatSec: '14.7', lkpLngDegDMS: '95', lkpLngMinDMS: '0', lkpLngSec: '57.42' }),
    ]) {
      expect(p.lat).toBeCloseTo(29.7040833, 6)
      expect(p.lng).toBeCloseTo(-95.01595, 6)
    }
  })

  it('a minus sign beside W is west, not back to east; beside E it is not a position', () => {
    expect(at({ lkpLatDeg: '29.7', lkpLngDeg: '-95.3' })).toEqual({ lat: 29.7, lng: -95.3 })
    expect(at({ lkpLatDeg: '29.7', lkpLngDeg: '-95.3', lkpLngDir: 'E' })).toEqual(nowhere)
    expect(at({ lkpLatDeg: '29.7', lkpLngDeg: '95.3 W', lkpLngDir: '' })).toEqual({ lat: 29.7, lng: -95.3 })
    expect(at({ lkpLatDeg: '29.7', lkpLngDeg: '95.3', lkpLngDir: '' })).toEqual(nowhere)
  })

  it('what cannot be read gives no position: never its first digits, never an older one', () => {
    for (const bad of ['29.3o', '29,35', '29.3.5', '291', '29 75']) {
      expect(at({ lkpLatDeg: bad, lkpLngDeg: '95.1', lkpLat: 29, lkpLng: -95 }), bad).toEqual(nowhere)
    }
    // One half only.
    expect(at({ lkpLatDeg: '29.5', lkpLngDeg: '' })).toEqual(nowhere)
    // Minutes left out are asked for, not taken as 0.
    expect(at({ coordinateFormat: 'DDM', lkpLatDegDDM: '29', lkpLatMin: '', lkpLngDegDDM: '95', lkpLngMin: '1.5' })).toEqual(nowhere)
  })

  it('the equator and Greenwich are places too', () => {
    expect(at({ lkpLatDeg: '0', lkpLngDeg: '0', lkpLat: 5, lkpLng: 5 })).toEqual({ lat: 0, lng: 0 })
  })

  it('an area: four sides the right way round, and its middle also across the date line', () => {
    const area = { ...initialAnswers(), areaNorthLat: '29.5', areaNorthLatDir: 'N', areaSouthLat: '29.2', areaSouthLatDir: 'N', areaWestLng: '94.75', areaWestLngDir: 'W', areaEastLng: '94.5', areaEastLngDir: 'W' }
    expect(areaBoundsFromFormData(area)).toEqual({ north: 29.5, south: 29.2, west: -94.75, east: -94.5 })
    expect(areaBoundsFromFormData({ ...area, areaNorthLat: '29.2', areaSouthLat: '29.5' })).toBeNull()
    expect(areaBoundsFromFormData({ ...area, areaWestLng: '94.5', areaEastLng: '94.75' })).toBeNull()
    expect(areaBoundsFromFormData({ ...area, areaEastLng: '' })).toBeNull()
    const across = { ...area, areaNorthLat: '17', areaNorthLatDir: 'S', areaSouthLat: '19', areaSouthLatDir: 'S', areaWestLng: '178', areaWestLngDir: 'E', areaEastLng: '179', areaEastLngDir: 'W' }
    // From 178 E over 180 to 179 W is 3 degrees; the middle is 179.5 E.
    expect(wizardRowsFromAnswers({ ...across, incidentType: 'missing_vessel' }).incident).toMatchObject({ lkp_lat: -18, lkp_lng: 179.5 })
  })
})

describe('wearing a life jacket: yes, no, not known', () => {
  const saved = (v: Answers) => {
    const { victims } = wizardRowsFromAnswers({ ...initialAnswers(), incidentType: 'missing_person_piw', victims: [{ ...v, name: 'One' }] })
    return [victims[0].has_life_jacket, victims[0].life_jacket_type]
  }
  it('starts at not known, and is saved as not known, never as "no"', () => {
    expect(lifeJacketAnswer(emptyVictim())).toBeNull()
    expect(saved(emptyVictim())).toEqual([null, null])
    // A form begun on an older version of this app, which started at "no".
    expect(lifeJacketAnswer({ ...emptyVictim(), hasLifeJacket: false })).toBeNull()
    expect(saved({ ...emptyVictim(), hasLifeJacket: false })).toEqual([null, null])
  })
  it('"no" is false with the type none, "yes" keeps its type, and taking it back clears both', () => {
    const no = withLifeJacket(emptyVictim(), false)
    expect(saved(no)).toEqual([false, 'none'])
    expect(lifeJacketAnswer(no)).toBe(false)
    const yes = { ...withLifeJacket(no, true), lifeJacketType: 'type_ii', lifeJacketColor: 'orange' }
    expect(saved(yes)).toEqual([true, 'type_ii'])
    expect(withLifeJacket(yes, null)).toMatchObject({ hasLifeJacket: null, lifeJacketType: '', lifeJacketColor: '' })
  })
  it('"no personal flotation device" on the conditions list answers it, unless somebody has', () => {
    expect(saved(withConditions(emptyVictim(), ['no_pfd']))).toEqual([false, 'none'])
    expect(lifeJacketAnswer(withConditions(withLifeJacket(emptyVictim(), true), ['no_pfd']))).toBe(true)
  })
})
