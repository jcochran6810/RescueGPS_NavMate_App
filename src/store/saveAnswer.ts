/**
 * One answer about a search, saved: in the row it belongs to and as an entry
 * on the record that says who and when.
 *
 * Whose row it is decides the way. A person is written by any crew on the
 * search, as before. The search itself (time, boat, trip) only where this
 * crew may change it; on command's search the answer goes as an entry marked
 * as a proposal, and command decides.
 */
import { canUpdateIncident } from '@/lib/incident'
import { ADD_CONDITIONS, ADD_MEDICAL_NOTE, personName, type VictimRow } from '@/lib/victim'
import { LKP_ERROR_NM } from '@/lib/sar'
import type { Incident, LkpPayload } from '@/lib/types'
import { answerDetails, fieldOf, fromState, type AnswerDetails, type AnswerState, type Entry, answerStates, sameAnswer } from '@/lib/wizard/answerStates.js'
import { incidentAnswers, incidentPatch, personAnswers, personPatch, withAnswer, wordsForPlace, type Patch, type PlaceValue } from '@/lib/wizard/answers'
import { answerRow, KEPT_AT_COMMAND, moreOf } from '@/lib/wizard/incidentRow'
import type { Answers } from '@/lib/wizard/rows'
import { WIZARD_SCHEMA } from '@/lib/wizard/rows'
import { entryWords } from '@/lib/wizard/words'
import { useAuth } from '@/store/useAuth'
import { entriesOf, myself, useAnswers } from '@/store/useAnswers'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useSearchPlan } from '@/store/useSearchPlan'
import { useTeams } from '@/store/useTeams'
import { peopleOf, personIdNow, useVictims } from '@/store/useVictims'

export interface Given {
  key: string
  personId?: string | null
  /** Null: not known. */
  value: unknown
  about?: boolean
  saidBy?: string | null
  /** How a place was given (`positionSource`). */
  positionSource?: string
}

export interface SearchAnswers {
  answers: Answers
  states: AnswerState[]
  entries: Entry[]
  /** False: this phone has not read what is known about the search. */
  read: boolean
}

/** Everything known about a search, with who said it. */
export function answersAbout(incident: Incident, people: VictimRow[], entries: Entry[]): SearchAnswers {
  const row = answerRow(incident)
  const answers = incidentAnswers(row ?? (incident as unknown as Record<string, unknown>), people)
  const at = answers.lkpLat === '' ? { lat: null, lng: null } : { lat: Number(answers.lkpLat), lng: Number(answers.lkpLng) }
  answers.areaDescription = wordsForPlace(String(answers.areaDescription), at, entries)
  return { answers, entries, states: answerStates(answers, entries), read: row !== null }
}

/** May this crew change the search itself, or does command decide? */
export const isOurs = (incident: Incident): boolean =>
  canUpdateIncident(incident, useAuth.getState().user?.id ?? null, useTeams.getState().activeTeamId)

/** What a medical answer adds. The list it goes on is not on this phone. */
const medical = (key: string, value: unknown): Record<string, unknown> | null =>
  key === 'medicalConditionCodes' ? { [ADD_CONDITIONS]: value } : key === 'medicalNotes' ? { [ADD_MEDICAL_NOTE]: value } : null

type Row = Record<string, unknown>
export interface SavedAnswer {
  incidentId: string
  /** The entry on the record. */
  entryId: string
  description: string
  /** It went to command to decide, and the search is as it was. */
  proposal: boolean
  /** Which answer, and what it says now. */
  key: string
  personId: string | null
  value: unknown
  before: AnswerState | null
  /** It can be taken back: not what was added to a list this phone does not have. */
  undo: boolean
  /** What puts the search back as it was. */
  back: { incident: Patch | null; people: { id: string; patch: Row }[] }
}

/** Null when nothing could be kept: nobody is signed in, or the person is gone. */
export async function saveAnswer(incidentId: string, given: Given): Promise<SavedAnswer | null> {
  const { key, about = false } = given
  const value = typeof given.value === 'string' ? given.value.trim() || null : given.value
  const incident = useIncidents.getState().visible().find((i) => i.id === incidentId)
  const field = incident && fieldOf(key, incident.incident_type)
  if (!incident || !field) return null
  const people = peopleOf(useVictims.getState(), incidentId)
  const { answers, states } = answersAbout(incident, people, entriesOf(useAnswers.getState(), incidentId))
  const personId = field.person === true ? (given.personId ?? people[0]?.id ?? null) : null
  const before = states.find((s) => s.key === key && s.personId === personId) ?? null
  const proposal = !field.person && !isOurs(incident)
  const hidden = KEPT_AT_COMMAND.includes(key)
  const back: SavedAnswer['back'] = { incident: null, people: [] }

  if (field.person) {
    const who = field.person === 'all' ? people : people.filter((p) => p.id === personId)
    if (who.length === 0) return null
    for (const p of who) {
      const now = personAnswers(p)
      const next = withAnswer(now, field, value, about)
      if (hidden && value === null) continue
      void useVictims.getState().edit(p, medical(key, value) ?? personPatch(now, next))
      if (!hidden) back.people.push({ id: p.id, patch: personPatch(next, now) })
    }
  } else if (!proposal) {
    const next = withAnswer(answers, field, value, about)
    if (field.kind === 'place') next.positionSource = given.positionSource ?? ''
    const patch = incidentPatch(answers, next)
    // Words about another place still stand in the row (wordsForPlace): out with them.
    const written = (moreOf(incident)?.details as Row | undefined)?.areaDescription
    if (written && !answers.areaDescription) patch['details.areaDescription'] ??= null
    // Its own name for a phone fix, as everywhere in this app.
    if (patch.lkp_source === 'gps_device') patch.lkp_source = 'field_gps'
    // The name it got by itself says what is missing.
    if (key === 'incidentType' && !answers.incidentName) {
      const label = WIZARD_SCHEMA.incidentTypes.find((t) => t.id === value)?.label
      if (label) patch.incident_name = `${label} ${incident.incident_number}`
    }
    void useIncidents.getState().updateIncident(incidentId, patch)
    back.incident = { ...incidentPatch(next, answers), ...(patch.incident_name ? { incident_name: incident.incident_name } : {}) }
    if ('lkp_lat' in patch) {
      back.incident.lkp_source = incident.lkp_source
      // The crew's choice between the old positions no longer stands.
      useSearchPlan.getState().setLkpChoice(incidentId, { use: undefined })
    }
    if (value === 'missing_person_piw' && key === 'incidentType' && people.length === 0) void addPeople(incidentId, 1)
  }

  const details: AnswerDetails = answerDetails({
    key, personId, value, about, from: hidden ? null : fromState(before), source: 'navmate',
    saidBy: given.saidBy?.trim() || null, by: myself(), proposal,
  })
  const i = people.findIndex((p) => p.id === personId)
  const description = entryWords({
    field, type: incident.incident_type, person: i < 0 || people.length < 2 ? null : personName(people[i], i),
    now: details, was: before, saidBy: details.saidBy as string | null, proposal, hidden, nowMs: Date.now(),
  })
  const entryId = await useAnswers.getState().say(incidentId, description, details)
  return entryId ? { incidentId, entryId, description, proposal, key, personId, value: details.value, before, undo: !hidden, back } : null
}

/** Taken back: the search is as it was, and the record says so. */
export async function undoAnswer(saved: SavedAnswer): Promise<void> {
  const { incidentId, back } = saved
  const incident = useIncidents.getState().visible().find((i) => i.id === incidentId)
  const people = peopleOf(useVictims.getState(), incidentId)
  const personId = saved.personId && personIdNow(saved.personId)
  // Somebody else has said something since: that stays.
  const now = incident && answersAbout(incident, people, []).states.find((s) => s.key === saved.key && s.personId === personId)
  const same = !!now && (now.state === 'known' ? sameAnswer(now.value, saved.value) : saved.value === null)
  if (same) {
    if (back.incident && Object.keys(back.incident).length > 0) void useIncidents.getState().updateIncident(incidentId, back.incident)
    for (const { id, patch } of back.people) {
      const p = people.find((x) => x.id === personIdNow(id))
      if (p && Object.keys(patch).length > 0) void useVictims.getState().edit(p, patch)
    }
  }
  await useAnswers.getState().say(incidentId, `Taken back. ${saved.description}`, { kind: 'undo', v: 1, entryId: saved.entryId, by: myself() })
}

/**
 * A place for a search command runs: an LKP record, which command reads and
 * can take over. How far off it is goes along only when somebody said so.
 */
export async function sendPlace(
  incident: Incident,
  p: PlaceValue & { lat: number; lng: number },
  how: { gps: boolean; atMs: number; note: string },
): Promise<boolean> {
  const payload = {
    source: how.gps ? 'gps' : 'estimated',
    object_type: '',
    ...(p.exact ? { position_error_nm: LKP_ERROR_NM.gps } : p.radiusNm ? { position_error_nm: p.radiusNm } : {}),
    time_in_water: null,
    last_seen_alive: null,
  } as LkpPayload
  return !!(await useSarRecords.getState().createRecord({
    kind: 'lkp', lat: p.lat, lon: p.lng, recorded_at: new Date(how.atMs).toISOString(), payload, note: how.note,
    team_id: useTeams.getState().activeTeamId, incident_id: incident.id,
  }))
}

/** One more person in the water, with nothing known about them yet. */
export async function addPeople(incidentId: string, many: number): Promise<boolean> {
  return useVictims.getState().add(incidentId, Array.from({ length: many }, () => ({ status: 'missing', has_life_jacket: null })))
}
