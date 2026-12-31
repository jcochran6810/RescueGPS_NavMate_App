/**
 * An answer in words: on the open search, and in the entry that goes on the
 * incident's record, which command shows as it is.
 */
import { formatPlace } from '@/lib/placeText'
import { fieldLabel, optionsOf, type AnswerState, type Entry, type Field, type GivenAnswer } from './answerStates.js'
import type { PlaceValue } from './answers'
import { dayWords } from './start'

type Format = 'dd' | 'ddm' | 'dms'

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** "7:12 PM", with the day when it is not today. */
export function momentWords(iso: unknown, nowMs: number): string {
  const at = Date.parse(String(iso ?? ''))
  if (!Number.isFinite(at)) return ''
  const day = dayWords(at, nowMs)
  return day === 'today' ? clock(at) : `${clock(at)} ${day}`
}

const about = (on: boolean | undefined, words: string) => (on ? `about ${words}` : words)

/** A value in words, without its label. '' for none. */
export function valueWords(field: Field, value: unknown, est: boolean | undefined, nowMs: number, format: Format = 'ddm'): string {
  if (value === null || value === undefined || value === '') return ''
  switch (field.kind) {
    case 'place': {
      const p = value as PlaceValue
      const at = p.lat !== null && p.lng !== null
        ? `${formatPlace({ lat: p.lat, lon: p.lng }, format)}${p.exact ? ', exact' : p.radiusNm ? `, within ${p.radiusNm} nm` : ''}`
        : ''
      return [at, p.words].filter(Boolean).join('. ')
    }
    case 'when':
    case 'time':
    case 'datetime':
      return about(est, momentWords(value, nowMs) || String(value))
    case 'position': {
      const p = value as { lat: number; lng: number }
      return formatPlace({ lat: p.lat, lon: p.lng }, format)
    }
    case 'height': {
      const h = value as { feet: string; inches: string }
      return about(est, `${h.feet} ft ${h.inches || 0} in`)
    }
    case 'yesno':
      return value === true ? 'Yes' : 'No'
    case 'multiselect':
      return (Array.isArray(value) ? value : [value]).map((v) => optionsOf(field).find((o) => o.value === v)?.label ?? String(v)).join(', ')
    default:
      return about(est, optionsOf(field).find((o) => o.value === (value === 'field_gps' ? 'gps_device' : value))?.label ?? String(value).replace(/_/g, ' '))
  }
}

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** What a line says for an answer: its value, "Not known" or "Not asked". */
export function stateWords(s: Pick<AnswerState, 'field' | 'state' | 'value' | 'about'>, nowMs: number, format?: Format): string {
  if (s.state === 'not_asked') return 'Not asked'
  return s.state === 'not_known' ? 'Not known' : capital(valueWords(s.field, s.value, s.about, nowMs, format))
}

/**
 * Who said it, and when: "Command, 7:56 PM". A value without an entry was there
 * before entries were, which only a phone that has read them can tell (`read`).
 */
export function saidWords(a: Pick<GivenAnswer, 'by' | 'at' | 'saidBy'>, nowMs: number, me: string | null, read = true): string {
  if (!a.at) return read ? 'Entered earlier' : 'Who and when has not reached this phone'
  const who = a.by?.id && a.by.id === me ? 'You' : (a.by?.label ?? 'Somebody')
  return [`${who}, ${momentWords(a.at, nowMs)}`, a.saidBy ? `said by ${a.saidBy}` : ''].filter(Boolean).join(', ')
}

/**
 * What command does with what a crew sent about a search command runs. A
 * number of missing people becomes that many on its list.
 */
export function commandDoes(type: unknown, sent: { id: string | null; key: string; value: unknown }, entries: Entry[], onList: number): string {
  if (entries.some((e) => e.details?.kind === 'keep' && e.details.entryId === sent.id)) return 'Command kept its own answer.'
  const many = sent.key === 'peopleCount' && type === 'missing_person_piw' ? Number(sent.value) : 0
  if (!(many > 1)) return 'Command decides.'
  return many > onList ? 'Command adds the people.' : 'They are on the list.'
}

/** The line on the record: "Life jacket on, Person 1: No (was Yes). Said by the wife." */
export function entryWords(e: {
  field: Field
  type: unknown
  person: string | null
  now: Pick<AnswerState, 'state' | 'value' | 'about'>
  was: Pick<AnswerState, 'state' | 'value' | 'about'> | null
  saidBy: string | null
  proposal: boolean
  /** The value stays out of it: the line is read by everybody on the search. */
  hidden?: boolean
  nowMs: number
}): string {
  const words = (s: Pick<AnswerState, 'state' | 'value' | 'about'>) =>
    s.state === 'known' ? capital(valueWords(e.field, s.value, s.about, e.nowMs)) : 'Not known'
  const label = [fieldLabel(e.field, e.type), e.person].filter(Boolean).join(', ')
  const was = e.was && e.was.state !== 'not_asked' && !e.hidden ? ` (was ${words(e.was)})` : ''
  return [
    `${e.proposal ? 'For command to decide. ' : ''}${label}: ${e.hidden && e.now.state === 'known' ? 'answered' : words(e.now)}${was}.`,
    e.saidBy ? `Said by ${e.saidBy}.` : '',
  ].filter(Boolean).join(' ')
}
