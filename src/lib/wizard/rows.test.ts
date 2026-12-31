/**
 * NavMate saves and reads a search exactly as RescueGPS does.
 *
 * wizardContract.fixtures.json is written by RescueGPS from its real code
 * (frontend/src/__tests__/wizardContract.test.js) and copied here by its
 * frontend/scripts/sync-wizard-contract.sh. Every case's answers go through
 * this app's copy (rows.ts, answerStates.js) and must give the same incidents
 * row, the same victims rows, the same entry on the record, and the same list
 * of what is known, not known and not asked.
 */
process.env.TZ = 'UTC'

import { describe, expect, it } from 'vitest'
import fixtures from './wizardContract.fixtures.json'
import schema from './wizardSchema.json'
import {
  answerStates, countStates, groupsFor, keyFactStates, nextQuestions, openProposals, startDetails, type AnswerState, type Entry,
} from './answerStates.js'
import { incidentAnswers, lifeJacketAnswer, withLifeJacket } from './answers'
import { areaBoundsFromFormData, getCoordinatesFromFormData, wizardRowsFromAnswers, type Answers } from './rows'
import { addVictimId, blank, dbIncident } from '@/test/wizardRows'

interface Case {
  id: string
  draft?: boolean
  keys: { incidentNumber: string; clientId: string }
  answers: Answers
  started?: Answers
  incident: Record<string, unknown>
  victims: Record<string, unknown>[]
  entries?: Entry[]
  states?: unknown[]
  counts?: unknown
  keyFacts?: { known: number; of: number }
  next?: string[]
  proposals?: string[]
}
const CASES = fixtures.cases as unknown as Case[]
/** A state as the fixtures keep it. */
const slim = (s: AnswerState) => Object.fromEntries(Object.entries(s).filter(([k]) => !['field', 'group', 'person', 'words', 'differs'].includes(k)))

describe('wizard contract, version 2 (RescueGPS fixtures)', () => {
  it('is the schema version the fixtures were written for', () => {
    expect(fixtures.version).toBe(schema.version)
    expect(schema.version).toBe(2)
    expect(CASES.length).toBeGreaterThan(20)
  })

  for (const c of CASES) {
    it(`${c.id}: the same incidents row and victims rows`, () => {
      const rows = wizardRowsFromAnswers(c.answers, c.keys)
      expect(rows.incident).toEqual(c.incident)
      expect(rows.victims).toEqual(c.victims)
    })
    if (!c.entries) continue
    it(`${c.id}: the same entry, states and next questions`, () => {
      const start = c.entries!.find((e) => e.details?.kind === 'start')
      if (start) {
        const { source, by, via } = start.details as { source: string; by: { id: string; label: string }; via?: unknown }
        expect(startDetails(c.started ?? c.answers, { source, by, via })).toEqual(start.details)
      }
      const states = answerStates(c.answers, c.entries)
      expect(countStates(states)).toEqual(c.counts)
      expect(JSON.parse(JSON.stringify(states.filter((s) => s.state !== 'not_asked').map(slim)))).toEqual(c.states)
      const facts = keyFactStates(c.answers, states)
      expect({ known: facts.filter((f) => f.state === 'known').length, of: facts.length }).toEqual(c.keyFacts)
      expect(nextQuestions(c.answers, c.entries, states).map((q) => ((q.person ?? 0) > 0 ? `${q.key} ${q.person! + 1}` : q.key))).toEqual(c.next)
      expect(openProposals(states, c.entries).map((p) => p.key)).toEqual(c.proposals)
    })
    it(`${c.id}: the saved rows read back as the same answers, and nothing nobody gave`, () => {
      const people = c.victims.map((v, i) => addVictimId(v, c.answers.victims?.[i]?.rowId))
      const back = incidentAnswers(dbIncident(c.incident), people)
      const seen = (a: Answers) => answerStates(a, []).filter((s) => s.state === 'known' && !HIDDEN.includes(s.key)).map((s) => [s.key, s.person, s.value, s.about ?? false])
      expect(seen(back)).toEqual(seen(c.answers))
    })
  }
})
/** What a phone sends and never reads back. */
const HIDDEN = ['reporterPhone', 'reporterContact', 'eyewitnessContact', 'eyewitnessName', 'medicalConditionCodes', 'medicalNotes', 'incidentPassword']

describe('nothing is invented', () => {
  it('a kind and nothing else: no level, no salt water, no "exact", no gender, no swimming, no fall', () => {
    for (const t of schema.incidentTypes) {
      const { incident, victims } = wizardRowsFromAnswers({ ...blank(), incidentType: t.id }, { incidentNumber: 'INC-1', clientId: 'c' })
      expect(incident).toMatchObject({ urgency_level: null, lkp_is_exact: null, lkp_lat: null, lkp_lng: null, lkp_time: null, incident_time: null, time_last_alive: null, details: {} })
      expect(victims).toHaveLength(t.id === 'missing_person_piw' ? 1 : 0)
      for (const v of victims) {
        const said = Object.entries(v).filter(([, x]) => x !== null && !(Array.isArray(x) && x.length === 0))
        expect(said).toEqual([['status', 'missing']])
      }
    }
  })
  it('every question of the old form has a group in every kind that asked it', () => {
    // The fields of version 1, by kind, copied from its schema before it was replaced.
    for (const [type, keys] of Object.entries(V1)) {
      const have = new Set(groupsFor(type).flatMap((g) => g.fields.flatMap((f) => [f.key, ...((f as { covers?: string[] }).covers ?? [])])))
      expect(keys.split(' ').filter((k) => !have.has(k)), type).toEqual([])
    }
  })
  it('never sends a number no place on earth has', () => {
    const base = { ...blank(), incidentType: 'missing_person_piw' }
    for (const bad of [{ lkpLat: '29', lkpLng: '9448.7' }, { lkpLatDeg: '29', lkpLngDeg: '948123' }, { lkpLat: '29.3', lkpLng: '' }]) {
      const { incident } = wizardRowsFromAnswers({ ...base, ...bad }, { incidentNumber: 'INC-1', clientId: 'c' })
      expect([incident.lkp_lat, incident.lkp_lng]).toEqual([null, null])
    }
  })
})
const V1 = {
  missing_person_piw: 'activity activityDescription age areaDescription confidenceLevel eyewitnessContact eyewitnessName fallFromHeight fallHeight fallSource fatigue fitnessStatus gender hasLifeJacket height hypothermiaRisk impactPosition incidentPassword incidentTime incidentType injuries lastSeenTime lifeJacketColor lifeJacketReflective lifeJacketType lkp lowerClothing lowerClothingColor medicalConditionCodes medicalNotes name positionKnown positionSource reportedTime seaState swimmingAbility upperClothing upperClothingColor victimState waterActivity waterType weight',
  missing_vessel: 'age areaDescription bearing confidenceLevel departure departureLocation departureTime destination destinationAreaDescription destinationDescription destinationKnown expectedArrivalTime eyewitnessContact eyewitnessName gender hasLifeJacket height incidentPassword incidentTime incidentType lastSeenTime lifeJacketColor lifeJacketReflective lifeJacketType lkp lowerClothing lowerClothingColor name piwDetails piwPossibility positionKnown positionSource registrationNumber reportedTime speed upperClothing upperClothingColor watercraftColor watercraftDescription watercraftLength watercraftName watercraftType weight',
  found_watercraft: 'age areaDescription confidenceLevel eyewitnessContact eyewitnessName foundCondition foundWatercraftType gender hasLifeJacket height incidentPassword incidentTime incidentType lastSeenTime lifeJacketColor lifeJacketReflective lifeJacketType lkp lowerClothing lowerClothingColor name positionKnown positionSource registrationNumber reportedTime upperClothing upperClothingColor watercraftColor weight',
  debris_found: 'activityDescription debrisDescription debrisQuantity debrisSpread debrisType incidentPassword incidentType lkp reporterContact reportingSource searchNotes searchPriority',
  other: 'areaDescription confidenceLevel description eyewitnessContact eyewitnessName incidentName incidentPassword incidentTime incidentType lastSeenTime lkp positionKnown positionSource reportedTime',
}

/** The boxes a draft of the older form had. */
const boxes = { coordinateFormat: 'DD', lkpLatDir: 'N', lkpLngDir: 'W' }

describe('a position in the answers is read the strict way', () => {
  const at = (over: Answers) => getCoordinatesFromFormData({ ...blank(), ...boxes, ...over })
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
    const area = { ...blank(), areaNorthLat: '29.5', areaNorthLatDir: 'N', areaSouthLat: '29.2', areaSouthLatDir: 'N', areaWestLng: '94.75', areaWestLngDir: 'W', areaEastLng: '94.5', areaEastLngDir: 'W' }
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
    const { victims } = wizardRowsFromAnswers({ ...blank(), incidentType: 'missing_person_piw', victims: [{ ...v, name: 'One' }] })
    return [victims[0].has_life_jacket, victims[0].life_jacket_type]
  }
  it('starts at not known, and is saved as not known, never as "no"', () => {
    expect(lifeJacketAnswer({})).toBeNull()
    expect(saved({})).toEqual([null, null])
    // A form begun on an older version of this app, which started at "no".
    expect(lifeJacketAnswer({ hasLifeJacket: false })).toBeNull()
    expect(saved({ hasLifeJacket: false })).toEqual([null, null])
  })
  it('"no" is false with the type none, "yes" keeps its type, and taking it back clears both', () => {
    const no = withLifeJacket({}, false)
    expect(saved(no)).toEqual([false, 'none'])
    expect(lifeJacketAnswer(no)).toBe(false)
    const yes = { ...withLifeJacket(no, true), lifeJacketType: 'type_ii', lifeJacketColor: 'orange' }
    expect(saved(yes)).toEqual([true, 'type_ii'])
    expect(withLifeJacket(yes, null)).toMatchObject({ hasLifeJacket: null, lifeJacketType: '', lifeJacketColor: '' })
  })
  it('a first "yes" says nothing about reflective tape; a second one keeps what was said', () => {
    // The column starts at false, also for a person entered on an older version.
    expect(withLifeJacket({ hasLifeJacket: null, lifeJacketReflective: false }, true).lifeJacketReflective).toBeNull()
    expect(withLifeJacket({ hasLifeJacket: true, lifeJacketReflective: false }, true).lifeJacketReflective).toBe(false)
  })
})
