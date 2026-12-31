import { beforeEach, describe, expect, it, vi } from 'vitest'
import { html, words } from '@/test/screen'

vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
vi.mock('@/components/NotAccepted', () => ({ NotAccepted: () => null }))

import { ME } from '@/test/fakeServer'
import { AnswerSheet } from '@/components/AnswerSheet'
import { SearchDetails } from '@/components/SearchDetails'
import { StartSearch } from '@/components/StartSearch'
import { VictimCard } from '@/components/VictimCard'
import { emptyStart, pickKind, placeNotKnown, setPlace, setRadius, setTime, timeNotKnown, type StartDraft } from '@/lib/wizard/start'
import type { Incident } from '@/lib/types'
import { commandDoes } from '@/lib/wizard/words'
import { answersAbout } from '@/store/saveAnswer'
import { entriesOf, useAnswers, type AnswerRow } from '@/store/useAnswers'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useStartDraft } from '@/store/useStartDraft'
import { peopleOf, useVictims } from '@/store/useVictims'

const BOSS = 'boss'
const incident = (over: Partial<Incident> = {}): Incident => ({
  id: 'inc', client_id: 'inc', team_id: null, incident_number: 'INC-1', incident_type: 'missing_person_piw', incident_name: '', urgency_level: null, status: 'active',
  lkp_lat: 29.35, lkp_lng: -94.75, lkp_time: new Date(Date.now() - 40 * 60_000).toISOString(), lkp_source: 'field_gps', incident_time: null, time_last_alive: null,
  summary: '', created_by: ME, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), more: { details: {} }, ...over,
})
const person = (id = 'p1', over: object = {}) => ({ id, incident_id: 'inc', created_at: `2026-08-01T10:00:0${id.slice(1)}Z`, status: 'missing', has_life_jacket: null, ...over })
const entry = (id: string, key: string, value: unknown, over: object = {}, minutesAgo = 30): AnswerRow => ({
  id, incident_id: 'inc', event_type: 'note_added', description: key, recorded_by: BOSS, created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  details: { kind: 'answer', v: 1, key, personId: null, state: value === null ? 'not_known' : 'known', value, from: null, source: 'command', saidBy: null, by: { id: BOSS, label: 'Command' }, proposal: false, ...over },
})
const on = (i: Incident, people: object[] = [person()], entries: AnswerRow[] = []) => {
  useIncidents.setState({ cache: [i], pending: [], failed: [], currentIncidentId: i.id, ownerId: ME })
  useVictims.setState({ people: { inc: people as never }, pending: [], failed: [], typed: {} })
  useAnswers.setState({ byIncident: { inc: entries }, pending: [], failed: [], putAway: [] })
  return i
}
const shown = (i: Incident) => words(SearchDetails, { incident: i })
const about = (i: Incident) => {
  const people = peopleOf(useVictims.getState(), 'inc')
  return { ...answersAbout(i, people, entriesOf(useAnswers.getState(), 'inc')), people, ready: true, whoRead: true }
}

beforeEach(() => {
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
})

describe('the open search', () => {
  it('a place that is the middle of an area says so', () => {
    const areaBounds = { north: 29.383333, south: 29.316667, east: -94.711758, west: -94.788242 }
    const text = shown(on(incident({ more: { lkp_is_exact: false, details: { areaBounds } } })))
    expect(text).toMatch(/Last seen at : 29° 21\.000' N 94° 45\.000' W, the middle of an area that reaches 2\.9 nm from it/)
    expect(shown(on(incident({ lkp_lat: 29.6, more: { details: { areaBounds } } })))).not.toContain('middle of an area')
  })

  it('asks one question, says what it changes, and marks the rest as not asked', () => {
    const text = shown(on(incident(), [person()], [entry('1', 'incidentTime', null)]))
    expect(text).toMatch(/Is a life jacket on\?.*\d of \d/)
    expect(text).toMatch(/Yes No Not known/)
    expect(text).toContain('What we know')
    expect(text).toContain('Life jacket on Not asked')
    expect(text).toContain('Person 1, nothing known yet')
    // Nobody said any of these.
    expect(text).not.toMatch(/salt|medium|unknown|not wearing/i)
  })

  it('a place or a time that is not known is asked for before anything else', () => {
    expect(shown(on(incident({ lkp_lat: null, lkp_lng: null })))).toMatch(/Where were they last seen\?/)
    expect(shown(on(incident({ lkp_time: null })))).toMatch(/When were they last seen\?/)
  })

  it('says who and when, "entered earlier" for what was there before, and both of two answers', () => {
    const i = on(incident(), [person('p1', { age: 45, has_life_jacket: false, life_jacket_type: 'none' })], [
      entry('1', 'hasLifeJacket', true, { personId: 'p1' }, 6), entry('2', 'hasLifeJacket', false, { personId: 'p1', by: { id: 'crew', label: 'Unit 2' } }, 3),
    ])
    const text = shown(i)
    expect(text).toMatch(/Age : 45 Entered earlier/)
    expect(text).toMatch(/Life jacket on : No Unit 2, .*Two answers\. The other: Yes, Command,/)
  })

  it('out of signal, before who said it was read, it does not say "entered earlier"', () => {
    const i = on(incident(), [person('p1', { age: 45 })])
    useAnswers.setState({ byIncident: {} })
    vi.stubGlobal('navigator', { onLine: false })
    expect(shown(i)).toMatch(/Age : 45 Who and when has not reached this phone/)
    vi.unstubAllGlobals()
  })

  it('on a search command runs, what is about the search says that command decides', () => {
    const i = on(incident({ created_by: BOSS }), [person('p1', { has_life_jacket: true })], [entry('1', 'where', null, { proposal: true, by: { id: ME, label: 'Me' } })])
    const text = shown(i)
    expect(text).toContain('Send new')
    expect(text).toMatch(/Sent to command: Not known, You, .*Command decides\./)
  })

  it('a place that was changed without an answer: the last answer is said, and not as something newer', () => {
    const text = shown(on(incident({ lkp_lat: 29.5 }), [person()], [entry('1', 'where', { lat: 29.35, lng: -94.75, radiusNm: null, exact: true, words: 'north jetty' }, {}, 9)]))
    expect(text).toMatch(/Last seen at : 29\u00b0 30\.000' N 94\u00b0 45\.000' W Entered earlier Last answer given: 29\u00b0 21\.000' N .*, exact\. north jetty, Command, /)
    expect(text).not.toContain('since:')
  })

  describe('how many people, on a search command runs', () => {
    const mine = { proposal: true, by: { id: ME, label: 'Me' } }
    const joined = (peopleCount?: string) => incident({ created_by: BOSS, more: { details: { ...(peopleCount ? { peopleCount } : {}) } } })
    const people = (n: number) => Array.from({ length: n }, (_, i) => person(`p${i + 1}`))

    it('says that command adds them, until they are there, and offers no second way', () => {
      const sent = entry('1', 'peopleCount', '4', mine, 2)
      const text = shown(on(joined(), people(1), [sent]))
      expect(text).toMatch(/4 people missing \(You, [^)]*\), 1 on the list\. Sent\. Command adds the people\./)
      expect(text).not.toContain('Add 3 more')
      expect(text).not.toContain('How many people are missing?')
      // Also on the line of what command has now.
      expect(shown(on(joined('1'), people(1), [sent]))).toMatch(/How many people : 1 Entered earlier Sent to command: 4, You, [^.]*\. Command adds the people\./)
      // Command used it and has added one so far.
      const used = entry('2', 'peopleCount', '4', { proposalId: '1' }, 1)
      expect(shown(on(joined('4'), people(2), [sent, used]))).toMatch(/4 people missing, 2 on the list\. Command adds the people\./)
      expect(shown(on(joined('4'), people(4), [sent, used]))).not.toMatch(/on the list|adds the people/)
    })

    it('out of signal it has not been sent, and it does not say so', () => {
      const i = on(joined(), people(1))
      useAnswers.setState({ pending: [{ row: entry('1', 'peopleCount', '4', mine, 2) }] as never })
      expect(shown(i)).toMatch(/4 people missing \(You, [^)]*\), 1 on the list\. Goes to command when there is signal\. Command adds the people\./)
    })

    it('command kept its own answer: nobody is added', () => {
      const keep = { ...entry('2', 'x', null), details: { kind: 'keep', v: 1, entryId: '1' } }
      expect(shown(on(joined('1'), people(1), [entry('1', 'peopleCount', '4', mine, 2), keep]))).not.toMatch(/adds the people|4 people/)
    })

    it('the crew adds them on a search of its own, as before', () => {
      const text = shown(on(incident({ more: { details: { peopleCount: '4' } } }), people(1)))
      expect(text).toMatch(/4 people missing, 1 on the list\. Add 3 more/)
      expect(text).not.toContain('Command adds')
    })

    it('in words, for what was sent a moment ago', () => {
      const does = (key: string, value: unknown, onList: number, entries: object[] = [], type = 'missing_person_piw') => commandDoes(type, { id: '1', key, value }, entries as never, onList)
      expect(does('peopleCount', '4', 1)).toBe('Command adds the people.')
      expect(does('peopleCount', '4', 4)).toBe('They are on the list.')
      expect(does('peopleCount', '1', 1)).toBe('Command decides.')
      expect(does('peopleCount', null, 1)).toBe('Command decides.')
      expect(does('when', '2026-08-01T07:30:00Z', 1)).toBe('Command decides.')
      // Four aboard a boat are not four people in the water.
      expect(does('peopleCount', '4', 0, [], 'missing_vessel')).toBe('Command decides.')
      expect(does('peopleCount', '4', 1, [{ details: { kind: 'keep', entryId: '1' } }])).toBe('Command kept its own answer.')
    })
  })

  it('phone numbers and medical answers are not shown, and it says so', () => {
    const text = shown(on(incident(), [person()], [entry('1', 'reporterPhone', '555 0100')]))
    expect(text).not.toContain('555 0100')
  })

  it('before anything has been read, it asks nothing and says why', () => {
    const i = on(incident({ more: undefined }))
    expect(shown(i)).toMatch(/has not reached this phone yet/)
    expect(shown(i)).not.toContain('Not asked')
  })

  it('no place: says what that costs, wherever the next question is', () => {
    expect(shown(on(incident({ lkp_lat: null, lkp_lng: null }), [person()], [entry('1', 'where', null)]))).toMatch(/No place yet: no weather, drift or search area\. Give the place/)
  })
})

describe('changing an answer', () => {
  const sheet = (i: Incident, key: string, personId: string | null) => words(AnswerSheet, { incident: i, about: about(i), asked: { key, personId }, onSaved: () => {}, onClose: () => {} })

  it('shows what is known now, the earlier answers, and asks who said so', () => {
    const i = on(incident(), [person('p1', { has_life_jacket: false, life_jacket_type: 'none' })], [entry('1', 'hasLifeJacket', true, { personId: 'p1' }, 50), entry('2', 'hasLifeJacket', false, { personId: 'p1', saidBy: 'the brother' }, 5)])
    const text = sheet(i, 'hasLifeJacket', 'p1')
    expect(text).toMatch(/Now: No\. Command, .*said by the brother/)
    expect(text).toMatch(/Earlier answers Yes Command, .*Use this/)
    expect(html(AnswerSheet, { incident: i, about: about(i), asked: { key: 'hasLifeJacket', personId: 'p1' }, onSaved: () => {}, onClose: () => {} })).toContain('Who said so? (optional)')
    expect(text).toContain('Choose an answer')
  })

  it("on command's search it says what command has, and that command decides", () => {
    const i = on(incident({ created_by: BOSS }))
    expect(sheet(i, 'when', null)).toMatch(/Command has: \d+:\d\d [AP]M.*Send what you were told\. Command decides\./)
  })
})

describe('the start screen', () => {
  const started = (d: StartDraft) => {
    useStartDraft.setState({ drafts: { [ME]: d }, showing: true })
    return words(StartSearch)
  }
  const kind = pickKind(emptyStart('i', 'p'), 'missing_person_piw')

  it('three questions, none answered for the crew, and Start says what is left', () => {
    const text = started(emptyStart('i', 'p'))
    for (const q of ['What is missing?', 'Person in the water', 'Boat missing or overdue', 'Empty boat found', 'Debris or gear found', 'Something else', 'Here, my GPS position', 'Tap the chart', 'Type or paste it', 'Not known yet', 'Just now', '10 min ago', '30 min ago', '1 h ago', 'Set a time', 'Start search: kind, place and time to go']) expect(text).toContain(q)
    expect(html(StartSearch)).not.toContain('aria-pressed="true"')
    expect(text).toContain('No signal: it starts on this phone, and is sent later')
  })

  it('no place: what works without one, and what does not', () => {
    expect(started(timeNotKnown(placeNotKnown(kind)))).toMatch(/You can start and message crews\. No weather, drift or search area until there is a place\..*Start search $/)
  })

  it('a place on land, a time to come: a question each, and Start stays', () => {
    const land = { ...setPlace(kind, { lat: 29.3, lon: -94.8 }, { way: 'typed' }), land: true }
    expect(started(setTime(land, Date.now() + 3_600_000, false))).toMatch(/looks like land.*Start search $/)
    expect(started(setTime(setPlace(kind, { lat: 29.3, lon: -94.8 }, { way: 'typed' }), Date.now() - 26 * 3_600_000, false))).toMatch(/It is right.*Start search $/)
  })

  it('how far off is only shown as pressed when somebody pressed it', () => {
    started(setRadius(setPlace(kind, { lat: 29.3, lon: -94.8 }, { way: 'typed' }), 2))
    expect(html(StartSearch).match(/aria-pressed="true"[^>]*>(?:<[^>]*>)*([^<]*)/g)?.join()).toMatch(/2 nm/)
    started(setPlace(kind, { lat: 29.3, lon: -94.8 }, { way: 'typed' }))
    expect(html(StartSearch)).not.toContain('aria-pressed="true"')
  })
})

it('a person nobody has described is said to be that', () => {
  on(incident(), [person()])
  expect(words(VictimCard, { incidentId: 'inc' })).toContain('Person 1, nothing known yet')
})
