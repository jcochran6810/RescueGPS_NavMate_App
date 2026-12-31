/**
 * Setting an answer about a search, and what that changes in the database.
 *
 * The questions, their words and their choices are in wizardSchema.json, and
 * what is known, not known or not asked is worked out in answerStates.js:
 * both are RescueGPS's, copied. This file is NavMate's half: the forms those
 * answers are kept in, one answer put into them, and the columns that differ
 * afterwards, by the same mapping a new search is saved with (rows.ts).
 *
 * Nothing is required. What nobody said stays empty.
 */
import { cmOf, inFeetAndPounds, kgOf } from '@/lib/bodySize'
import { jacketOf, pfdOf } from '@/lib/survival'
import { hasNote, type SideNote } from '@/lib/victim'
import { answersIn, clothingChoice, optionsOf, type AnswerState, type AnswerValue, type Entry, type Field } from './answerStates.js'
import { areaStillHolds, INCIDENT_DETAIL_KEYS, wholeBox, toDbIncident, toDbVictim, WIZARD_SCHEMA as schema, wizardIncidentFromAnswers, type Answers } from './rows'

export interface Option {
  value: string
  label: string
}

/** The kinds of search, in the words of the start screen. */
export const INCIDENT_KINDS = schema.incidentTypes as { id: string; label: string; startLabel: string; startNote?: string }[]
export const kindLabel = (id: unknown): string | null => INCIDENT_KINDS.find((t) => t.id === id)?.startLabel ?? null

export const optionsFor = (name: string | undefined): Option[] =>
  name ? ((schema.options as unknown as Record<string, Option[]>)[name] ?? []) : []

const pad2 = (n: number) => String(n).padStart(2, '0')
/** Today, or `d`, as a date box has it: the phone's own calendar. */
export function localDateString(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** The same, with the clock: what a date and time box holds. */
export const localDateTimeString = (d: Date): string =>
  `${localDateString(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`

/** What goes on the record: a trip time as the moment it was, so a screen in another time zone shows the right clock. */
export const savedValue = (field: Pick<Field, 'kind'>, value: unknown): unknown =>
  field.kind === 'datetime' && typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : value

/** A search nobody has said anything about yet. */
export const emptyAnswers = (): Answers => ({
  incidentType: '', lkpLat: '', lkpLng: '', positionKnown: null, positionRadiusNm: null, areaDescription: '', positionSource: '',
  lkpTime: '', lkpTimeEstimated: null, incidentTime: '', incidentTimeEstimate: null, description: '',
  watercraftType: '', foundWatercraftType: '', debrisType: '',
  // Questions answered "Not known", and the words an answer came from.
  notKnown: [], words: {}, victims: [],
})

/** A person nobody has said anything about yet. */
export const emptyPerson = (rowId: string): Answers => ({ rowId, hasLifeJacket: null, notKnown: [] })

/** Is this answer about the people, not about the search? Any crew on the search may write those. */
export const isAboutPeople = (s: Pick<AnswerState, 'person' | 'group'>): boolean =>
  s.person !== null || schema.groups.find((g) => g.id === s.group)?.person !== undefined

/* ---- The life jacket ---------------------------------------------------- */

/**
 * Which of the three a person's answers say. A "no" without the type 'none' is
 * a question nobody answered: older versions of this form started at "no".
 */
export function lifeJacketAnswer(v: Answers): boolean | null {
  const said = pfdOf(jacketOf({ has_life_jacket: v.hasLifeJacket, life_jacket_type: v.lifeJacketType }))
  if (said !== 'unknown') return said === 'yes'
  return v.hasLifeJacket === true || v.lifeJacketType === 'type_iv' ? true : null
}

/** An answer as the fields it is saved in, all together: "No" carries the type 'none' (RescueGPS lifeJacketFields). */
export function withLifeJacket(v: Answers, answer: boolean | null): Answers {
  if (answer === true) {
    return {
      ...v, hasLifeJacket: true, lifeJacketType: v.lifeJacketType === 'none' ? '' : (v.lifeJacketType || ''),
      // The column starts at false: before the life jacket itself was known, that was nobody's answer.
      lifeJacketReflective: v.hasLifeJacket === true ? (v.lifeJacketReflective ?? null) : null,
    }
  }
  return { ...v, hasLifeJacket: answer, lifeJacketType: answer === false ? 'none' : '', lifeJacketColor: '', lifeJacketReflective: null }
}

/* ---- A place ------------------------------------------------------------ */

export interface PlaceValue {
  lat: number | null
  lng: number | null
  radiusNm: number | null
  exact: boolean
  words: string | null
}

/** A phone fix with an error over this many metres (0.1 nm) is a circle, not a point. The same in RescueGPS. */
const ROUGH_FIX_M = 185
export const fixRadiusNm = (accuracyM: number | null | undefined): number | null =>
  accuracyM && accuracyM > ROUGH_FIX_M ? Math.ceil((accuracyM / 1852) * 10) / 10 : null

/** What an answer to "where" is, from the buttons that ask for it. A phone fix says how far off it is itself. */
export function placeValue(p: { lat: number; lon: number; accuracyM?: number | null; accuracyNote?: string; words?: string }): PlaceValue {
  const words = [p.words?.trim(), p.accuracyNote && `Position from a phone. ${p.accuracyNote}`].filter(Boolean).join('\n')
  return { lat: p.lat, lng: p.lon, radiusNm: fixRadiusNm(p.accuracyM), exact: false, words: words || null }
}

export function withPlace(a: Answers, p: PlaceValue | null): Answers {
  const at = p && p.lat !== null && p.lng !== null ? { lat: p.lat, lng: p.lng } : null
  return {
    ...a,
    // The box and "how sure" were about the place before this one.
    areaBounds: null,
    ...(at ? { confidenceLevel: '' } : {}),
    lkpLat: at ? Number(at.lat.toFixed(6)) : '',
    lkpLng: at ? Number(at.lng.toFixed(6)) : '',
    positionRadiusNm: (at && p?.radiusNm) || null,
    positionKnown: at && p?.radiusNm ? false : at && p?.exact ? true : null,
    areaDescription: p?.words ?? '',
  }
}

/** Within about a meter. */
export const samePoint = (a: { lat: number | null; lng: number | null }, b: { lat: number | null; lng: number | null }): boolean =>
  a.lat === null || b.lat === null || a.lng === null || b.lng === null
    ? a.lat === b.lat && a.lng === b.lng
    : Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5

/**
 * The area in words, as long as it is about the position the search has now.
 * Words that were said about another position, or before there was one, do not
 * describe this one: they are still among the earlier answers. Words nobody is
 * on record for stay.
 */
export function wordsForPlace(words: string, at: { lat: number | null; lng: number | null }, entries: readonly Entry[]): string {
  if (!words || at.lat === null || at.lng === null) return words
  const said = answersIn(entries as Entry[]).filter((a) => a.key === 'where' && !a.proposal && (a.value as PlaceValue | null)?.words?.trim() === words.trim())
  const last = said.at(-1)?.value as PlaceValue | undefined
  return !last || samePoint(last, at) ? words : ''
}

/* ---- One answer --------------------------------------------------------- */

/** What a number can be. The same in RescueGPS. */
const NUMBER_LIMITS: Record<string, [number, number]> = {
  age: [0, 120], weight: [1, 1000], watercraftLength: [1, 2000], peopleCount: [1, 10000], bearing: [0, 360], speed: [0, 100], fallHeight: [1, 1000],
}
/** Why a typed number cannot be right, or null. A text that is no number is not asked about here. */
export function numberProblem(field: Field, value: unknown): string | null {
  if (field.kind === 'height') {
    const h = (value ?? {}) as { feet?: string; inches?: string }
    const [ft, inch] = [Number(h.feet), Number(h.inches || 0)]
    return !h.feet || (ft >= 1 && ft <= 8 && inch >= 0 && inch < 12) ? null : 'Type 1 to 8 feet and 0 to 11 inches.'
  }
  const limits = NUMBER_LIMITS[field.key]
  if (!limits || !['number', 'age'].includes(field.kind) || !/^[\d.]+$/.test(String(value ?? ''))) return null
  const n = Number(value)
  return n >= limits[0] && n <= limits[1] ? null : `Type a number from ${limits[0]} to ${limits[1]}.`
}

const isNumber = (v: unknown) => /^\d+(\.\d+)?$/.test(String(v ?? '').trim())

/** The answers with this one in them. Null: not known, which empties the field. */
export function withAnswer(a: Answers, field: Field, value: AnswerValue, about = false): Answers {
  const est = (key: string | undefined, on: boolean) => (key ? { [key]: on ? about : null } : {})
  switch (field.kind) {
    case 'place':
      return withPlace(a, value as PlaceValue | null)
    case 'when': {
      // "They went in then" goes along with "then".
      const then = a.incidentTime && minute(a.incidentTime) === minute(a.lkpTime)
      return {
        ...a, lkpTime: value ?? '', lkpTimeEstimated: value ? about : null,
        ...(then ? { incidentTime: value ?? '', incidentTimeEstimate: value ? about : null } : {}),
      }
    }
    case 'position': {
      const p = value as { lat: number; lng: number } | null
      return { ...a, [field.lat!]: p?.lat ?? '', [field.lng!]: p?.lng ?? '' }
    }
    case 'height': {
      const h = value as { feet: string; inches: string } | null
      return { ...a, [field.feet!]: h?.feet ?? '', [field.inches!]: h?.inches ?? '', ...est(field.estimate, !!h) }
    }
    case 'age':
      return isNumber(value)
        ? { ...a, age: String(value).trim(), ageGroup: '', ageEstimate: about }
        : { ...a, age: '', ageGroup: value ?? '', ageEstimate: null }
    case 'clothing': {
      // Said to be something else now: the wetsuit of the answer before goes.
      const dry = {
        ...a, clothingType: '',
        ...(a.upperClothing === 'wetsuit_top' ? { upperClothing: '' } : {}),
        ...(a.lowerClothing === 'wetsuit_bottom' ? { lowerClothing: '' } : {}),
      }
      const sets = optionsOf(field).find((o) => o.value === value)?.sets
      const next = { ...dry, ...sets }
      // Clothes that say something else would win over this answer: taken out with it.
      return clothingChoice(next) === (value ?? null) ? next : { ...next, upperClothing: '', lowerClothing: '', ...sets }
    }
    case 'yesno':
      return field.key === 'hasLifeJacket' ? withLifeJacket(a, value as boolean | null) : { ...a, [field.key]: value ?? null }
    default:
      return { ...a, [field.key]: value ?? '', ...est(field.estimate, value !== null && value !== undefined) }
  }
}

/* ---- What an answer changes on a saved search --------------------------- */

/** An answer in incidents.details, as a change names it beside the columns. */
export const DETAIL = 'details.'
export type Patch = Record<string, unknown>

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const COLUMNS_NOT_HERE = ['details', 'incident_number', 'status', 'incident_name']

/** The columns and details (as `details.key`) that these answers change. Null takes one out. */
export function incidentPatch(before: Answers, after: Answers): Patch {
  const [a, b] = [before, after].map((x) => toDbIncident(wizardIncidentFromAnswers(x)))
  const [da, db] = [a.details, b.details] as Row[]
  const patch: Patch = {}
  for (const k of Object.keys(b)) if (!COLUMNS_NOT_HERE.includes(k) && !same(a[k], b[k])) patch[k] = b[k]
  for (const k of INCIDENT_DETAIL_KEYS) if (!same(da[k], db[k])) patch[DETAIL + k] = db[k] ?? null
  if (after.incidentName && after.incidentName !== before.incidentName) patch.incident_name = after.incidentName
  // A position is its two halves, and what was said about it: also when this
  // phone never read what was said about the one before.
  const place = ['lkp_lat', 'lkp_lng', DETAIL + 'positionRadiusNm', DETAIL + 'areaBounds', DETAIL + 'areaDescription']
  if (place.some((k) => k in patch)) {
    Object.assign(patch, { lkp_lat: b.lkp_lat, lkp_lng: b.lkp_lng, lkp_is_exact: b.lkp_is_exact })
    for (const k of ['positionKnown', 'positionRadiusNm', 'areaBounds', 'areaDescription']) patch[DETAIL + k] = db[k] ?? null
  }
  // A time at the place nobody knew stays not known: the time it happened is another answer.
  if (a.lkp_time === null && same(before.lkpTime, after.lkpTime)) {
    if (a.lkp_lat !== null || !('incident_time' in patch)) delete patch.lkp_time
    delete patch[`${DETAIL}lkpTimeEstimated`]
  }
  // Taken back: not known, not the time it happened instead.
  if (after.lkpTime === '' && before.lkpTime && 'lkp_time' in patch) Object.assign(patch, { lkp_time: null, [`${DETAIL}lkpTimeEstimated`]: null })
  // "They went in then", on a search that has only the time at the place (an
  // older version): said that they were seen then, or that time would read as
  // a copy of this one from now on and be asked again.
  if ('incident_time' in patch && !after.lastSeenTime && SEEN_TYPES.includes(str(after.incidentType)) && minute(patch.incident_time) === minute(after.lkpTime)) {
    Object.assign(patch, {
      time_last_alive: b.time_last_alive, time_last_alive_estimated: b.time_last_alive_estimated,
      [`${DETAIL}lastSeenTime`]: db.lastSeenTime, [`${DETAIL}lastSeenTimeEstimated`]: db.lastSeenTimeEstimated,
    })
  }
  return patch
}
type Row = Record<string, unknown>

/** What an age in words is called beside the columns of a person (lib/victim SIDE_NOTES). */
const AGE_NOTE: Record<string, SideNote> = { child: 'age_child', adult: 'age_adult', over_65: 'age_over_65' }

/**
 * The columns these answers change on a person, with the side notes under
 * their own names (lib/victim SIDE_NOTES). Medical conditions are not here:
 * this phone never has the list, so it only ever adds to it (store/useVictims).
 */
export function personPatch(before: Answers, after: Answers): Patch {
  const [a, b] = [toDbVictim(before), toDbVictim(after)]
  const patch: Patch = {}
  for (const k of Object.keys(b)) {
    if (k.startsWith('medical_') || same(a[k], b[k])) continue
    patch[k] = b[k]
  }
  if ('height_cm' in patch) {
    const [ft, inch] = [Number(after.heightFeet) || null, after.heightFeet ? Number(after.heightInches) || 0 : null]
    Object.assign(patch, { height_ft: ft, height_in: inch, height_cm: cmOf(ft, inch) })
  }
  if ('weight_kg' in patch) {
    const lb = Number(after.weight) || null
    Object.assign(patch, { weight_lbs: lb, weight_kg: kgOf(lb) })
  }
  const notes = (v: Answers): Patch => ({
    age_estimated: v.ageEstimate === true && !!v.age,
    ...Object.fromEntries(Object.entries(AGE_NOTE).map(([g, note]) => [note, v.ageGroup === g && !v.age])),
  })
  const [na, nb] = [notes(before), notes(after)]
  for (const k of Object.keys(nb)) if (na[k] !== nb[k]) patch[k] = nb[k]
  return patch
}

/* ---- Saved rows as answers ---------------------------------------------- */

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const bool = (v: unknown) => (typeof v === 'boolean' ? v : null)
const flag = (value: string, on: unknown) => (value === '' ? null : on === true)
const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v))
/** Kinds where the time at the place is when somebody saw them. */
const SEEN_TYPES = ['missing_person_piw', 'missing_vessel']
const minute = (v: unknown) => Math.floor(Date.parse(str(v)) / 60_000)

/** The table's words for two of the answers. */
const SWIM_WORD: Record<string, string> = { expert: 'excellent', strong: 'good' }

/** A person's row, as this phone keeps it, as their answers. */
export function personAnswers(row: Row): Answers {
  const size = inFeetAndPounds(row)
  const [feet, weight, age] = [str(size.height_ft), str(size.weight_lbs), str(row.age)]
  return {
    rowId: row.id,
    status: str(row.status) || 'missing',
    name: str(row.name),
    age,
    ageGroup: Object.keys(AGE_NOTE).find((g) => hasNote(row, AGE_NOTE[g])) ?? '',
    ageEstimate: flag(age, hasNote(row, 'age_estimated')),
    gender: str(row.gender),
    weight,
    weightEstimate: flag(weight, row.weight_estimated),
    heightFeet: feet,
    heightInches: feet ? str(size.height_in) : '',
    heightEstimate: flag(feet, row.height_estimated),
    clothingType: str(row.clothing_type),
    upperClothing: str(row.upper_clothing),
    upperClothingColor: str(row.upper_clothing_color),
    lowerClothing: str(row.lower_clothing),
    lowerClothingColor: str(row.lower_clothing_color),
    hasLifeJacket: lifeJacketAnswer({ hasLifeJacket: row.has_life_jacket, lifeJacketType: row.life_jacket_type }),
    lifeJacketType: str(row.life_jacket_type),
    lifeJacketColor: str(row.life_jacket_color),
    lifeJacketReflective: bool(row.life_jacket_has_reflective),
    victimState: str(row.victim_state),
    waterActivity: str(row.water_activity),
    seaState: str(row.sea_state),
    injuries: str(row.injuries),
    hypothermiaRisk: str(row.hypothermia_risk),
    fatigue: str(row.fatigue_level),
    fitnessStatus: str(row.fitness_status),
    swimmingAbility: SWIM_WORD[str(row.swimming_ability)] ?? str(row.swimming_ability),
    medicalConditionCodes: [],
    medicalNotes: '',
  }
}

/** The names a search gets by itself, which nobody chose. */
const OWN_NAME = new RegExp(`^(${[...schema.incidentTypes.map((t) => t.label), 'Incident'].map((l) => l.replace(/[/()]/g, '\\$&')).join('|')}) INC-`)

/**
 * A saved search as its answers (RescueGPS answersFromIncident): only what
 * somebody answered. `row` holds the columns, and `row.details` the rest.
 */
export function incidentAnswers(row: Row, people: Row[]): Answers {
  const d = (row.details ?? {}) as Row
  const type = str(row.incident_type)
  const [lat, lng] = [num(row.lkp_lat), num(row.lkp_lng)]
  const placed = lat !== '' && lng !== ''
  // A position moved since is a point of its own, not the old circle.
  const holds = areaStillHolds({ lkpLat: lat, lkpLng: lng, areaBounds: d.areaBounds, positionRadiusNm: d.positionRadiusNm })
  const radius = holds && Number(d.positionRadiusNm) > 0 ? Number(d.positionRadiusNm) : null
  const exact = bool(row.lkp_is_exact ?? d.positionKnown)
  const [incidentTime, seen] = [str(row.incident_time), str(row.time_last_alive || d.lastSeenTime)]
  let when = str(row.lkp_time)
  // Copies are not answers: the last seen time the start wrote from "when",
  // and a place time that was only the incident time.
  const seenTypes = SEEN_TYPES.includes(type)
  const copy = seenTypes && minute(seen) === minute(when)
  if (seenTypes && !seen && minute(when) === minute(incidentTime)) when = ''
  const name = str(row.incident_name)
  const debris = type === 'debris_found'
  const reportingSource = str(d.reportingSource) || (debris ? str(row.reporter_name) : '')
  return {
    incidentName: OWN_NAME.test(name) ? '' : name,
    incidentType: type,
    urgencyLevel: str(row.urgency_level),
    positionKnown: placed && !holds && d.areaBounds && exact === false ? null : exact,
    lkpLat: placed ? lat : '',
    lkpLng: placed ? lng : '',
    positionRadiusNm: radius,
    areaDescription: str(d.areaDescription),
    areaBounds: radius || !holds ? null : wholeBox(d.areaBounds),
    positionSource: str(d.positionSource || row.lkp_source),
    confidenceLevel: str(row.lkp_confidence || d.confidenceLevel),
    eyewitnessName: str(row.witness_name || d.eyewitnessName),
    lkpTime: when,
    lkpTimeEstimated: when ? d.lkpTimeEstimated === true : null,
    incidentTime,
    incidentTimeEstimate: incidentTime ? row.incident_time_estimated === true : null,
    lastSeenTime: copy ? '' : seen,
    lastSeenTimeEstimate: seen && !copy ? (row.time_last_alive_estimated ?? d.lastSeenTimeEstimated) === true : null,
    reportedTime: str(d.reportedTime),
    peopleCount: str(d.peopleCount),
    watercraftType: str(d.watercraftType || row.vessel_type),
    watercraftName: str(row.vessel_name || d.watercraftName),
    watercraftColor: str(row.vessel_color || d.watercraftColor),
    watercraftLength: str(row.vessel_length || d.watercraftLength),
    registrationNumber: str(row.vessel_registration || d.watercraftRegistration),
    watercraftDescription: str(d.watercraftDescription),
    foundWatercraftType: str(d.foundVesselType),
    foundCondition: str(d.foundCondition),
    departureLat: num(d.departureLat), departureLng: num(d.departureLng),
    departureLocation: str(d.departureLocation), departureTime: str(d.departureTime),
    bearing: str(d.bearing), speed: str(d.speed), expectedArrivalTime: str(d.expectedArrivalTime),
    destinationKnown: bool(d.destinationKnown),
    destinationLat: num(d.destinationLat), destinationLng: num(d.destinationLng),
    destinationDescription: str(d.destinationDescription), destinationAreaDescription: str(d.destinationAreaDescription),
    debrisType: str(d.debrisType), debrisDescription: str(d.debrisDescription), debrisQuantity: str(d.debrisQuantity),
    debrisSpread: str(d.debrisSpread), debrisRelated: str(d.debrisRelated),
    reportingSource,
    reporterName: debris && str(row.reporter_name) === reportingSource ? '' : str(row.reporter_name),
    reporterRelation: str(row.reporter_relation),
    fallFromHeight: bool(d.fallFromHeight), fallHeight: str(d.fallHeight),
    fallHeightEstimated: str(d.fallHeight) ? d.fallHeightEstimated === true : null,
    fallSource: str(d.fallSource), impactPosition: str(d.impactPosition), waterType: str(d.waterType),
    depthCalculation: d.depthCalculation ?? null,
    activity: str(row.activity_at_incident || d.activityAtIncident), activityDescription: str(d.activityDescription),
    possiblyInjured: bool(row.possibly_injured ?? d.possiblyInjured),
    piwPossibility: bool(d.piwPossibility), piwDetails: str(d.piwDetails),
    searchPriority: str(d.searchPriority), searchPattern: str(d.searchPattern), searchNotes: str(d.searchNotes),
    description: str(d.description),
    victims: people.map(personAnswers),
  }
}

export { clothingChoice }
