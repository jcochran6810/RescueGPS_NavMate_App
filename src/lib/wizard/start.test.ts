/** The start screen's rules: what each press saves, what is asked about, and that nothing is made up. */
process.env.TZ = 'America/Chicago'

import { describe, expect, it } from 'vitest'
import { incidentAnswers } from './answers'
import { withMore, saidForDatum } from './incidentRow'
import { WIZARD_SCHEMA as schema } from './rows'
import {
  agoWords, emptyStart, extrasOf, landQuestion, leftToGo, MINUTES_AGO, pickKind, placeNotKnown, radiusOf, setExtra, setPlace, setRadius, setTime, setWhen, setWords, standBy, type StartDraft, startLabel, startRows, stillToCome, timeNotKnown, timeQuestion,
} from './start'
import { dbIncident } from '@/test/wizardRows'
import { countsFrom } from '@/lib/incident'
import { searchLkp } from '@/lib/searchDatum'
import type { Incident } from '@/lib/types'

const NOW = Date.parse('2026-06-10T18:00:00Z')
const MIN = 60_000
const fresh = () => emptyStart('inc', 'person')
const KINDS = schema.incidentTypes.map((t) => t.id as string)
const rows = (d: StartDraft) => startRows(d, 'INC-1', { id: 'me', label: 'Unit 1' }, NOW)
/** The incident as this phone reads it back: the details come as columns (`details->key`). */
const saved = (d: StartDraft) => {
  const { details, ...row } = dbIncident(rows(d).incident)
  return withMore({ created_at: new Date(NOW).toISOString(), ...row, ...(details as object) })
}
const seen = (f: Partial<Record<'kind' | 'where' | 'when', (d: StartDraft) => StartDraft>> = {}) =>
  [f.kind ?? ((d: StartDraft) => pickKind(d, 'missing_person_piw')), f.where ?? ((d: StartDraft) => setPlace(d, { lat: 29.35, lon: -94.75 }, { way: 'gps', accuracyM: 8 })), f.when ?? ((d: StartDraft) => setWhen(d, 'just_now', NOW))].reduce((d, step) => step(d), fresh())

describe('three questions, any order', () => {
  it.each(KINDS)('%s: all six orders save the same incident, person and entry', (type) => {
    const steps = {
      what: (d: StartDraft) => pickKind(d, type),
      where: (d: StartDraft) => setPlace(d, { lat: 29.34122, lon: -94.71081 }, { way: 'typed' }),
      when: (d: StartDraft) => setWhen(d, 'minus_30', NOW),
    }
    const orders = [['what', 'where', 'when'], ['what', 'when', 'where'], ['where', 'what', 'when'], ['where', 'when', 'what'], ['when', 'what', 'where'], ['when', 'where', 'what']] as const
    const all = orders.map((o) => rows(o.reduce((d, k) => steps[k](d), fresh())))
    for (const r of all) expect(r).toEqual(all[0])
    expect(all[0].incident.incident_type).toBe(type)
    expect(all[0].people).toHaveLength(type === 'missing_person_piw' ? 1 : 0)
  })

  it('the button says what is left, and each of the three can be "not known"', () => {
    let d = fresh()
    expect(startLabel(d)).toBe('Start search: kind, place and time to go')
    d = pickKind(d, 'missing_vessel')
    expect(startLabel(d)).toBe('Start search: place and time to go')
    d = placeNotKnown(d)
    expect(startLabel(d)).toBe('Start search: time to go')
    d = timeNotKnown(d)
    expect(leftToGo(d)).toEqual([])
    expect(startLabel(d)).toBe('Start search')
  })
})

describe('nothing is made up', () => {
  /** What a start with no answers may still say: what it is, that it runs, and who opened it. */
  const ALWAYS = ['client_id', 'incident_number', 'incident_type', 'incident_name', 'status']

  it.each(KINDS)('%s with place and time not known: every other column is empty', (type) => {
    const { incident, people } = rows(timeNotKnown(placeNotKnown(pickKind(fresh(), type))))
    const said = Object.entries(incident).filter(([k, v]) => !ALWAYS.includes(k) && v !== null && v !== false && !(typeof v === 'object' && Object.keys(v as object).length === 0))
    expect(said).toEqual([])
    for (const p of people) {
      expect(Object.entries(p).filter(([k, v]) => !['id', 'status', 'is_person'].includes(k) && v !== null && v !== false && !(Array.isArray(v) && v.length === 0))).toEqual([])
      expect(p.has_life_jacket).toBeNull()
    }
  })

  it('no place is no place: not 0, 0 and not a city, also when there are words for it', () => {
    for (const d of [seen({ where: placeNotKnown }), seen({ where: (x) => setWords(x, 'off the north jetty') })]) {
      const { incident, entry } = rows(d)
      expect([incident.lkp_lat, incident.lkp_lng]).toEqual([null, null])
      expect(JSON.stringify([incident, entry])).not.toMatch(/"l(at|ng|on)":\s*(0|29\.|30\.)/)
      expect(searchLkp({ records: [], incident: saved(d) }).lkp).toBeNull()
    }
    expect((rows(seen({ where: (x) => setWords(x, 'off the north jetty') })).incident.details as Record<string, unknown>).areaDescription).toBe('off the north jetty')
  })

  it('how far off: not pressed is not "exact", 2 nm is a circle, and a second press takes it back', () => {
    const none = rows(seen()).incident
    expect(none.lkp_is_exact).toBeNull()
    expect((none.details as Record<string, unknown>).positionKnown).toBeUndefined()

    const two = setRadius(seen(), 2)
    const { incident, entry } = rows(two)
    expect(incident.lkp_is_exact).toBe(false)
    expect(incident.details).toMatchObject({ positionKnown: false, positionRadiusNm: 2 })
    expect(entry.description).toContain('(within 2 nm)')
    expect(saidForDatum(saved(two))).toEqual({ errorNM: 2 })

    expect(rows(setRadius(seen(), 0)).incident.lkp_is_exact).toBe(true)
    expect(radiusOf(setRadius(two, 2))).toBeNull()
  })

  it('a circle counts only while the position is its middle', () => {
    const i = saved(setRadius(seen(), 2))
    expect(saidForDatum({ ...i, lkp_lat: 29.5 })).toEqual({})
    expect(incidentAnswers({ ...i, ...i.more, lkp_lat: 29.5 }, []).positionRadiusNm).toBeNull()
  })

  it('an area without a circle reaches from its middle to its corner: the datum never takes the middle for a GPS point', () => {
    // An older search, or a circle whose size was not kept: only the box is left.
    const i = saved(setRadius(seen(), 2))
    const details = { ...(i.more!.details as object), positionRadiusNm: undefined }
    const boxed = { ...i, more: { ...i.more, details } }
    expect(saidForDatum(boxed).errorNM).toBeCloseTo(2.83, 1)
    expect(searchLkp({ records: [], incident: boxed }).lkp).toMatchObject({ errorNM: saidForDatum(boxed).errorNM, errorAssumed: false })
    // Across the 180 degree line, and not about a position given later.
    expect(saidForDatum({ ...boxed, lkp_lat: 0, lkp_lng: 180, more: { details: { areaBounds: { north: 0.05, south: -0.05, east: -179.95, west: 179.95 } } } }).errorNM).toBeCloseTo(4.25, 1)
    expect(saidForDatum({ ...boxed, lkp_lat: 29.5 })).toEqual({})
  })

  it('the line for the record reads right a day later too: the date, and no "today" or "ago"', () => {
    const line = (d: StartDraft) => rows(d).entry.description
    expect(line(setWhen(seen(), 'minus_30', NOW))).toMatch(/ About 12:30 PM on Jun 10, 30 min before the search was started\.$/)
    expect(line(setWhen(seen(), 'just_now', NOW))).toMatch(/ 1:00 PM on Jun 10, when the search was started\.$/)
    const none = placeNotKnown(timeNotKnown(pickKind(fresh(), 'missing_vessel')))
    expect(line(none)).toBe('Search started in NavMate. Boat missing or overdue. Place not known. Time not known.')
  })

  it('10, 30 and 60 minutes ago are "about"; just now and a set time are not', () => {
    for (const way of Object.keys(MINUTES_AGO) as (keyof typeof MINUTES_AGO)[]) {
      const { incident } = rows(seen({ when: (d) => setWhen(d, way, NOW) }))
      expect(incident.lkp_time).toBe(new Date(NOW - MINUTES_AGO[way] * MIN).toISOString())
      expect((incident.details as Record<string, unknown>).lkpTimeEstimated).toBe(way !== 'just_now')
    }
  })
})

describe('the time that was given is the time that counts', () => {
  it('"last seen 1 h ago" alone starts the drift 1 h ago, for every kind', () => {
    for (const type of KINDS) {
      const i = saved(seen({ kind: (d) => pickKind(d, type), when: (d) => setWhen(d, 'minus_60', NOW) }))
      expect(i.lkp_time).toBe(new Date(NOW - 60 * MIN).toISOString())
      expect(searchLkp({ records: [], incident: i }).lkp?.timeMs).toBe(NOW - 60 * MIN)
      expect(i.incident_time).toBeNull()
    }
  })

  it('the card says what it counts from', () => {
    const since = (type: string, over: Partial<Incident> = {}) => countsFrom({ ...saved(seen({ kind: (d) => pickKind(d, type), when: (d) => setWhen(d, 'minus_60', NOW) })), ...over }).since
    expect(since('missing_person_piw')).toBe('since last seen')
    expect(since('missing_vessel')).toBe('since last contact')
    expect(since('found_watercraft')).toBe('since found')
    expect(since('debris_found')).toBe('since found')
    const early = new Date(NOW - 120 * MIN).toISOString()
    expect(countsFrom({ ...saved(seen()), incident_time: early })).toEqual({ atMs: NOW - 120 * MIN, since: 'since they went in' })
    expect(countsFrom({ ...saved(seen({ when: timeNotKnown })) })).toEqual({ atMs: NOW, since: 'since it was opened' })
  })

  it('when debris was found says nothing about when somebody was last alive', () => {
    for (const type of ['debris_found', 'found_watercraft', 'other']) {
      const { incident } = rows(seen({ kind: (d) => pickKind(d, type) }))
      expect(incident.time_last_alive).toBeNull()
    }
  })

  it('"they went in then" is the same time; "not known" is an answer too', () => {
    const at = new Date(NOW - 30 * MIN).toISOString()
    const base = seen({ when: (d) => setWhen(d, 'minus_30', NOW) })
    expect(extrasOf(base).map((e) => e.key)).toContain(schema.wentInThen.key)
    const yes = rows(setExtra(base, 'wentInThen', true))
    expect(yes.incident).toMatchObject({ incident_time: at, lkp_time: at, incident_time_estimated: true })
    const no = rows(setExtra(base, 'wentInThen', null))
    expect(no.incident.incident_time).toBeNull()
    expect(JSON.stringify(no.entry.details)).toContain('"incidentTime","personId":null,"state":"not_known"')
  })
})

describe('asked, never refused', () => {
  it('a time still to come: a question, "yesterday" when that was not to come, and the start is left without a time', () => {
    const d = seen({ when: (x) => setTime(x, NOW + 3 * 60 * MIN, false) })
    expect(timeQuestion(d, NOW)).toMatchObject({ kind: 'future', yesterdayMs: NOW - 21 * 60 * MIN })
    expect(leftToGo(d)).toEqual([])
    const { incident, entry } = rows(d)
    expect(incident.lkp_time).toBeNull()
    expect(incident.time_last_alive).toBeNull()
    // What was typed is on the record, for whoever sorts it out.
    expect(JSON.stringify(entry.details)).toContain('when it was entered')
    expect(timeQuestion(seen({ when: (x) => setTime(x, NOW + 2 * MIN, false) }), NOW)).toBeNull()
  })

  it('more than 24 h ago: asked once, and it can be right', () => {
    const at = NOW - 25 * 60 * MIN
    const d = seen({ when: (x) => setTime(x, at, false) })
    expect(timeQuestion(d, NOW)?.kind).toBe('old')
    expect(leftToGo(d)).toEqual([])
    expect(timeQuestion(standBy(d, 'old'), NOW)).toBeNull()
    expect(rows(d).incident.lkp_time).toBe(new Date(at).toISOString())
    // Another time is another question.
    expect(timeQuestion(setTime(standBy(d, 'old'), at - MIN, false), NOW)?.kind).toBe('old')
  })

  it('a place on land: a question, and the search starts with that place', () => {
    const d = { ...seen(), land: true }
    expect(landQuestion(d)).toBe(true)
    expect(leftToGo(d)).toEqual([])
    expect(landQuestion(standBy(d, 'land'))).toBe(false)
    expect(landQuestion({ ...seen(), land: null })).toBe(false)
    expect(rows(d).incident.lkp_lat).toBe(29.35)
  })
})

it('ages are read back in words', () => {
  expect([0, 10, 60, 90, 25 * 60].map((m) => agoWords(NOW - m * MIN, NOW))).toEqual(['just now', '10 min ago', '1 h ago', '1 h 30 min ago', '25 h ago'])
})

describe("this phone's own datum uses what was answered", () => {
  const datum = (d: StartDraft, over: object = {}) => searchLkp({ records: [], incident: { ...saved(d), ...over } }).lkp

  it('the circle somebody gave, else the usual error for a phone fix, marked as assumed', () => {
    expect(datum(setRadius(seen(), 2))).toMatchObject({ errorNM: 2, errorAssumed: false })
    expect(datum(seen())).toMatchObject({ errorAssumed: true })
    // Command moved the position: the circle was round another place.
    expect(datum(setRadius(seen(), 2), { lkp_lat: 29.6 })).toMatchObject({ errorAssumed: true })
  })

  it('a kayak drifts as a kayak, and a kind this app has no row for stays assumed', () => {
    const boat = seen({ kind: (d) => pickKind(d, 'missing_vessel') })
    const more = (watercraftType: string) => ({ more: { details: { watercraftType } } })
    expect(datum(boat, more('kayak'))).toMatchObject({ objectKey: 'kayak_sea', objectAssumed: false })
    expect(datum(boat, more('fishing_vessel'))).toMatchObject({ objectAssumed: true })
  })
})

describe('a later answer with a time still to come', () => {
  const now = new Date(2026, 7, 2, 0, 30).getTime()
  const at = (d: number, h: number, m: number) => new Date(2026, 7, d, h, m).getTime()

  it('23:45 typed at half past midnight is asked about, with the day it was most likely meant for', () => {
    for (const value of ['2026-08-02T23:45', new Date(at(2, 23, 45)).toISOString()]) {
      expect(stillToCome({ key: 'departureTime' }, value, now)).toMatchObject({ kind: 'future', yesterdayMs: at(1, 23, 45) })
    }
  })

  it('what has been, a clock a few minutes off, "not known" and a planned arrival are not', () => {
    expect(stillToCome({ key: 'when' }, new Date(at(1, 23, 45)).toISOString(), now)).toBeNull()
    expect(stillToCome({ key: 'when' }, new Date(now + 4 * 60_000).toISOString(), now)).toBeNull()
    expect(stillToCome({ key: 'when' }, null, now)).toBeNull()
    expect(stillToCome({ key: 'expectedArrivalTime' }, '2026-08-02T23:45', now)).toBeNull()
  })
})
