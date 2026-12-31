/**
 * Starting a search: what is missing, where, and when. Three questions in any
 * order, each of which can be "not known", and then it runs.
 *
 * Every rule of the start screen is here and none in the screen itself: what
 * each press writes, what is still to go, what is read back, and what is odd
 * enough to ask about. Asked, never refused: an odd answer gets a question
 * under it, and the search can start all the same.
 */
import { startDetails, type By, type FactAnswer } from './answerStates.js'
import { emptyAnswers, emptyPerson, placeValue, withLifeJacket, withPlace } from './answers'
import { WIZARD_SCHEMA as schema, wizardRowsFromAnswers, type Answers } from './rows'

export type WhereWay = 'gps' | 'map' | 'typed' | 'words' | 'not_known'
export type WhenWay = 'just_now' | 'minus_10' | 'minus_30' | 'minus_60' | 'time' | 'not_known'

export interface StartDraft {
  /** The incident this becomes. Chosen before the first press, so a second press cannot make a second one. */
  incidentId: string
  /** The same for the one person every "Person in the water" is. */
  personId: string
  answers: Answers
  /** How the place was given. Null: nobody has said anything yet. */
  where: WhereWay | null
  when: WhenWay | null
  /** What the GPS said about its own error, metres. */
  accuracyM: number | null
  /** What the chart draws at the place: true land, false water, null not known. */
  land: boolean | null
  /** Odd answers the crew was asked about and stands by. */
  sure: Sure[]
  /** Answers that are not needed to start, by question. Null: "Not known". */
  extras: Record<string, unknown>
}
export type Sure = 'land' | 'old'

export const emptyStart = (incidentId: string, personId: string): StartDraft => ({
  incidentId, personId, answers: emptyAnswers(), where: null, when: null, accuracyM: null, land: null, sure: [], extras: {},
})

/** Is there anything in it worth keeping? */
export const hasStarted = (d: StartDraft | null | undefined): d is StartDraft =>
  !!d && (!!d.answers.incidentType || d.where !== null || d.when !== null)

/* ---- What is missing ---------------------------------------------------- */

/** What was said about a boat says nothing about a person: the extra answers go with the kind. */
export const pickKind = (d: StartDraft, type: string): StartDraft =>
  d.answers.incidentType === type ? d : { ...d, answers: { ...d.answers, incidentType: type }, extras: {} }

/* ---- Where -------------------------------------------------------------- */

/** How far off a place can be said to be, nautical miles. 0 is "exact". */
export const RADII = schema.start.flatMap((q) => ('radiusChoicesNm' in q ? (q.radiusChoicesNm as number[]) : []))

/** `accuracyNote`: how good a phone fix was, when it was not good (lib/sayFix). It must not reach command looking exact. */
export function setPlace(
  d: StartDraft,
  p: { lat: number; lon: number },
  how: { way: 'gps' | 'map' | 'typed'; accuracyM?: number | null; accuracyNote?: string; words?: string },
): StartDraft {
  return {
    ...d,
    answers: {
      ...withPlace(d.answers, placeValue({ ...p, ...how })),
      positionSource: how.way === 'gps' ? 'gps_device' : how.way === 'map' ? 'map_selection' : '',
    },
    where: how.way, accuracyM: how.accuracyM ?? null, land: null, sure: d.sure.filter((s) => s !== 'land'),
  }
}

/** Words that say no position: kept as the area, with no weather or drift until there is a place. */
export const setWords = (d: StartDraft, words: string): StartDraft => ({
  ...noPlace(d), answers: { ...noPlace(d).answers, areaDescription: words.trim() }, where: 'words',
})
const noPlace = (d: StartDraft): StartDraft => ({
  ...d, answers: { ...withPlace(d.answers, null), positionSource: '' }, accuracyM: null, land: null, sure: d.sure.filter((s) => s !== 'land'),
})
export const placeNotKnown = (d: StartDraft): StartDraft => ({ ...noPlace(d), where: 'not_known' })

/** How far off it could be. Pressed again: not asked. Never "exact" by itself. */
export function setRadius(d: StartDraft, nm: number): StartDraft {
  const now = radiusOf(d)
  const next = now === nm ? null : nm
  return { ...d, answers: { ...d.answers, positionKnown: next === null ? null : next === 0, positionRadiusNm: next || null } }
}
export function radiusOf(d: StartDraft): number | null {
  if (typeof d.answers.positionRadiusNm === 'number') return d.answers.positionRadiusNm
  return d.answers.positionKnown === true ? 0 : null
}

export function placeOf(d: StartDraft): { lat: number; lon: number } | null {
  const { lkpLat, lkpLng } = d.answers
  return typeof lkpLat === 'number' && typeof lkpLng === 'number' ? { lat: lkpLat, lon: lkpLng } : null
}

/* ---- When --------------------------------------------------------------- */

export const MINUTES_AGO = { just_now: 0, minus_10: 10, minus_30: 30, minus_60: 60 } as const

export function setWhen(d: StartDraft, way: keyof typeof MINUTES_AGO, nowMs: number): StartDraft {
  return setTime(d, nowMs - MINUTES_AGO[way] * 60_000, way !== 'just_now', way)
}

/** `about`: the crew says it is a guess. */
export function setTime(d: StartDraft, atMs: number, about: boolean, way: WhenWay = 'time'): StartDraft {
  return {
    ...d,
    answers: { ...d.answers, lkpTime: new Date(atMs).toISOString(), lkpTimeEstimated: about },
    when: way,
    sure: d.sure.filter((s) => s !== 'old'),
  }
}

export const timeNotKnown = (d: StartDraft): StartDraft => ({
  ...d, answers: { ...d.answers, lkpTime: '', lkpTimeEstimated: null }, when: 'not_known', sure: d.sure.filter((s) => s !== 'old'),
})
export function timeOf(d: StartDraft): number | null {
  const t = Date.parse(String(d.answers.lkpTime ?? ''))
  return Number.isFinite(t) ? t : null
}

/** A phone clock may be a little off the one the time was read from. */
export const CLOCK_SLACK_MS = 5 * 60_000
const DAY_MS = 24 * 3_600_000

/** What is odd about a time: still to come, or more than a day ago. */
export function oddTime(atMs: number | null, nowMs: number): 'future' | 'old' | null {
  if (atMs === null) return null
  if (atMs - nowMs > CLOCK_SLACK_MS) return 'future'
  return nowMs - atMs > DAY_MS ? 'old' : null
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0)

/** "today", "yesterday", or the date. */
export function dayWords(atMs: number, nowMs: number): string {
  const days = Math.round((midnight(nowMs) - midnight(atMs)) / DAY_MS)
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days === -1) return 'tomorrow'
  return `on ${new Date(atMs).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`
}

export function agoWords(atMs: number, nowMs: number): string {
  const min = Math.round((nowMs - atMs) / 60_000)
  if (min < 0) return 'still to come'
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 48 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''} ago`
  return `${Math.floor(min / 1440)} days ago`
}

/** "About 7:12 PM today, 40 min ago". */
export const whenWords = (atMs: number, about: boolean, nowMs: number): string =>
  `${about ? 'About ' : ''}${clock(atMs)} ${dayWords(atMs, nowMs)}, ${agoWords(atMs, nowMs)}`

export interface TimeQuestion {
  kind: 'future' | 'old'
  text: string
  /** The same clock time a day earlier, where that has been. */
  yesterdayMs: number | null
}

/** The question under an odd time, or null when there is none (left). */
export function timeQuestion(d: StartDraft, nowMs: number): TimeQuestion | null {
  const q = questionAboutTime(timeOf(d), nowMs)
  return q?.kind === 'old' && d.sure.includes('old') ? null : q
}

/** A time that has not come yet, or is over a day old: what to ask about it. */
function questionAboutTime(at: number | null, nowMs: number): TimeQuestion | null {
  const odd = oddTime(at, nowMs)
  if (at === null || odd === null) return null
  if (odd === 'old') return { kind: 'old', text: `That is ${agoWords(at, nowMs)}. Is that right?`, yesterdayMs: null }
  const before = new Date(at)
  before.setDate(before.getDate() - 1)
  const yesterdayMs = before.getTime() <= nowMs ? before.getTime() : null
  const now = `It is ${clock(nowMs)} now.`
  return {
    kind: 'future',
    text: yesterdayMs === null ? `${now} That time is still to come.` : `${now} Did you mean yesterday?`,
    yesterdayMs,
  }
}

export const TIME_KINDS = ['when', 'time', 'datetime']
/** A plan, not something that has happened. */
const MAY_BE_AHEAD = ['expectedArrivalTime']

/**
 * What to ask about a later answer that names a time still to come. Nobody was
 * seen then: saved, it would stop the clock on how long they can live, and the
 * drift. Null: nothing wrong with it.
 */
export function stillToCome(field: { key: string }, value: unknown, nowMs: number): TimeQuestion | null {
  if (!value || MAY_BE_AHEAD.includes(field.key)) return null
  const q = questionAboutTime(Date.parse(String(value)), nowMs)
  return q?.kind === 'future' ? q : null
}

/** The chart draws land there and the crew has not said it is right. */
export const landQuestion = (d: StartDraft): boolean => d.land === true && !d.sure.includes('land') && placeOf(d) !== null

export const standBy = (d: StartDraft, what: Sure): StartDraft => ({ ...d, sure: [...d.sure.filter((s) => s !== what), what] })

/* ---- If you know it now ------------------------------------------------- */

export interface Extra {
  key: string
  question: string
  answers: FactAnswer[]
}

/** What more can be said now, for this kind. "Did they go in then?" needs a "then". */
export function extrasOf(d: StartDraft): Extra[] {
  const type = String(d.answers.incidentType)
  const facts = schema.keyFacts as unknown as Record<string, Extra[]>
  return ((schema.startExtra as Record<string, string[]>)[type] ?? []).flatMap((key) => {
    if (key === schema.wentInThen.key) return timeOf(d) === null ? [] : [schema.wentInThen as Extra]
    const fact = facts[type]?.find((f) => f.key === key)
    return fact ? [{ key, question: fact.question, answers: fact.answers }] : []
  })
}
/** The next one nobody has answered. */
export const nextExtra = (d: StartDraft): Extra | null => extrasOf(d).find((e) => !(e.key in d.extras)) ?? null
export const setExtra = (d: StartDraft, key: string, value: unknown): StartDraft => ({ ...d, extras: { ...d.extras, [key]: value } })

/* ---- Start -------------------------------------------------------------- */

/** What is still to answer, in words. Empty: the search can start. */
export function leftToGo(d: StartDraft): string[] {
  return [
    ...(d.answers.incidentType ? [] : ['kind']),
    ...(d.where === null ? ['place'] : []),
    ...(d.when === null ? ['time'] : []),
  ]
}

export function startLabel(d: StartDraft): string {
  const left = leftToGo(d)
  if (left.length === 0) return 'Start search'
  const words = left.length > 1 ? `${left.slice(0, -1).join(', ')} and ${left[left.length - 1]}` : left[0]
  return `Start search: ${words} to go`
}

/**
 * The answers as they are saved. A time still to come cannot be when somebody
 * was last seen: it stays out, and the open search asks for the time first.
 */
export function savedAnswers(d: StartDraft, nowMs: number): Answers {
  const at = timeOf(d)
  const future = oddTime(at, nowMs) === 'future'
  const a = future ? timeNotKnown(d).answers : d.answers
  const person = a.incidentType === 'missing_person_piw'
  const extras = Object.fromEntries(extrasOf(d).filter((e) => e.key in d.extras).map((e) => [e.key, d.extras[e.key]]))
  const { wentInThen, hasLifeJacket, ...about } = extras
  const notKnown = [
    ...(d.where === 'not_known' ? ['where'] : []),
    ...(d.when === 'not_known' || future ? ['when'] : []),
    ...('wentInThen' in extras && !wentInThen && !future ? ['incidentTime'] : []),
    ...Object.keys(about).filter((k) => about[k] === null),
  ]
  return {
    ...a,
    ...Object.fromEntries(Object.entries(about).map(([k, v]) => [k, v ?? ''])),
    ...(wentInThen && a.lkpTime ? { incidentTime: a.lkpTime, incidentTimeEstimate: a.lkpTimeEstimated } : {}),
    notKnown,
    ...(future && at !== null ? { words: { when: `${whenWords(at, false, nowMs)}, when it was entered` } } : {}),
    victims: person
      ? [{
          ...emptyPerson(d.personId),
          ...('hasLifeJacket' in extras ? withLifeJacket({}, hasLifeJacket as boolean | null) : {}),
          notKnown: 'hasLifeJacket' in extras && hasLifeJacket === null ? ['hasLifeJacket'] : [],
        }]
      : [],
  }
}

export interface StartedSearch {
  incident: Record<string, unknown>
  /** One row a person, with the id each is to have. */
  people: Record<string, unknown>[]
  /** What the start's one entry on the record says. */
  entry: { description: string; details: Record<string, unknown> }
}

/** Everything the start button saves. */
export function startRows(d: StartDraft, incidentNumber: string, by: By | null, nowMs: number): StartedSearch {
  const answers = savedAnswers(d, nowMs)
  const rows = wizardRowsFromAnswers(answers, { incidentNumber, clientId: d.incidentId })
  return {
    // This app's own name for a phone fix, which command knows a field position by.
    incident: d.where === 'gps' ? { ...rows.incident, lkp_source: 'field_gps' } : rows.incident,
    people: rows.victims.map((row, i) => ({ ...row, id: answers.victims?.[i]?.rowId ?? d.personId })),
    entry: {
      description: startWords(d, answers, nowMs),
      details: startDetails(answers, { source: 'navmate', by, via: { where: d.where, when: d.when, ...(d.accuracyM !== null ? { accuracyM: Math.round(d.accuracyM) } : {}) } }),
    },
  }
}

/** The time on the record: read hours or days later, so with its date, and counted from the start. */
function recordedWhen(atMs: number, about: boolean, startMs: number): string {
  const min = Math.round((startMs - atMs) / 60_000)
  const date = new Date(atMs).toLocaleDateString([], { month: 'short', day: 'numeric' })
  const gap = min < 1 ? 'when' : agoWords(atMs, startMs).replace(/ago$/, 'before')
  return `${about ? 'About ' : ''}${clock(atMs)} on ${date}, ${gap} the search was started`
}

/** The start in one line, for the record. */
function startWords(d: StartDraft, a: Answers, nowMs: number): string {
  const kind = schema.incidentTypes.find((t) => t.id === a.incidentType)?.startLabel ?? 'Search'
  const at = placeOf(d)
  const r = radiusOf(d)
  const where = at
    ? `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}${r === null ? '' : r === 0 ? ' (exact)' : ` (within ${r} nm)`}`
    : (String(a.areaDescription ?? '') || 'Place not known')
  const t = a.lkpTime ? timeOf(d) : null
  return `Search started in NavMate. ${kind}. ${where}. ${t === null ? 'Time not known' : recordedWhen(t, a.lkpTimeEstimated === true, nowMs)}.`
}
