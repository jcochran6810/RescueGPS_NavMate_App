/**
 * Who is being looked for.
 *
 * This is the command system's `victims` table, written from the field. Every
 * option below was read off that table's **live CHECK constraints** before it
 * was offered, for the reason CLAUDE.md records about incident types: a value
 * the database refuses fails at sync, and a failed op stops the whole offline
 * queue behind it. Adding a plausible-sounding option here is how a crew loses
 * a waypoint queued an hour later.
 *
 * The subset is deliberate. That table has 40 columns; a phone in a wheelhouse
 * gets the ones that change how the search is run:
 *
 *   - **what they look like**, because that is what the searchers are scanning
 *     for — clothing colours above all, which is the single most useful thing
 *     anyone on a boat can be told;
 *   - **what keeps them up**, because a life jacket is the difference between
 *     a search and a recovery, and the survival model reads it;
 *   - **what the water is doing to them** — clothing weight, build, swimming
 *     ability, intoxication — which is what the command side's survivability
 *     model takes.
 *
 * Height and weight are typed in **feet/inches and pounds**, and written to
 * the table's metric columns as well, which are the ones command reads
 * (lib/bodySize).
 */

import { cmOf, inFeetAndPounds, kgOf } from './bodySize'
import { isoOrNull } from './localTime'
import { faceDownOf, isCold, jacketOf, pfdOf, seaFrom, survivalEstimate, timeLeftText, type Facts, type JacketCode, type SurvivalEstimate } from './survival'

export interface VictimOption {
  value: string
  label: string
}

export const GENDERS: VictimOption[] = [
  { value: '', label: 'Not recorded' },
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'unknown', label: 'Unknown' },
]

export const BODY_TYPES: VictimOption[] = [
  { value: '', label: 'Not recorded' },
  { value: 'thin', label: 'Thin' },
  { value: 'average', label: 'Average' },
  { value: 'heavy', label: 'Heavy' },
]

/** How much the clothing weighs in the water — a survivability input. */
export const CLOTHING_TYPES: VictimOption[] = [
  { value: '', label: 'Not recorded' },
  { value: 'none', label: 'Little or none' },
  { value: 'light', label: 'Light clothing' },
  { value: 'heavy', label: 'Heavy clothing' },
  { value: 'immersion_suit', label: 'Immersion suit' },
]

export const SWIMMING_ABILITY: VictimOption[] = [
  { value: '', label: 'Not recorded' },
  { value: 'expert', label: 'Expert' },
  { value: 'strong', label: 'Strong' },
  { value: 'average', label: 'Average' },
  { value: 'weak', label: 'Weak' },
  { value: 'non_swimmer', label: 'Non-swimmer' },
  { value: 'unknown', label: 'Unknown' },
]

export const INTOXICATION: VictimOption[] = [
  { value: '', label: 'Not recorded' },
  { value: 'sober', label: 'Sober' },
  { value: 'impaired', label: 'Impaired' },
  { value: 'intoxicated', label: 'Intoxicated' },
  { value: 'unknown', label: 'Unknown' },
]

/** In the command system's words (its utils/subjects.js), so both screens say the same. */
export const VICTIM_STATUS: VictimOption[] = [
  { value: 'missing', label: 'Missing' },
  { value: 'located', label: 'Seen, not picked up yet' },
  { value: 'rescued', label: 'Picked up alive' },
  { value: 'self_rescued', label: 'Got out on their own' },
  { value: 'recovered', label: 'Found dead' },
]
export const statusLabel = (status: unknown): string =>
  VICTIM_STATUS.find((s) => s.value === (status || 'missing'))?.label ?? 'Missing'

export const LIFE_JACKET: VictimOption[] = [
  { value: 'unknown', label: 'Not known' },
  { value: 'yes', label: 'Wearing one' },
  { value: 'no', label: 'Not wearing one' },
]

/** What the form holds. Every field optional — a crew types what it knows. */
export interface VictimDraft {
  name: string
  age: string
  gender: string
  height_ft: string
  height_in: string
  height_estimated: boolean
  weight_lbs: string
  weight_estimated: boolean
  body_type: string
  hair_color: string
  upper_clothing: string
  upper_clothing_color: string
  lower_clothing: string
  lower_clothing_color: string
  clothing_type: string
  /** Null: nobody has said. */
  has_life_jacket: boolean | null
  /** With the answer above: 'none' is a confirmed "not wearing one" (lib/survival `jacketOf`). */
  life_jacket_type: string
  life_jacket_color: string
  life_jacket_has_reflective: boolean
  swimming_ability: string
  intoxication_level: string
  injuries: string
  status: string
}

export const EMPTY_VICTIM: VictimDraft = {
  name: '',
  age: '',
  gender: '',
  height_ft: '',
  height_in: '',
  height_estimated: false,
  weight_lbs: '',
  weight_estimated: false,
  body_type: '',
  hair_color: '',
  upper_clothing: '',
  upper_clothing_color: '',
  lower_clothing: '',
  lower_clothing_color: '',
  clothing_type: '',
  has_life_jacket: null,
  life_jacket_type: '',
  life_jacket_color: '',
  life_jacket_has_reflective: false,
  swimming_ability: '',
  intoxication_level: '',
  injuries: '',
  status: 'missing',
}

/**
 * The columns this app reads. Never everything: the table carries medical
 * detail this app has no screen for, and what is read stays on a phone that
 * may be handed round a boat.
 */
/** Answered about a person, and not on the description form. */
const IN_THE_WATER = ['victim_state', 'consciousness', 'water_activity', 'sea_state', 'fatigue_level', 'fitness_status', 'hypothermia_risk'] as const
export const VICTIM_COLUMNS = [
  'id', 'incident_id', 'created_at', ...Object.keys(EMPTY_VICTIM), 'height_cm', 'weight_kg', 'located_at', 'located_lat', 'located_lng',
  ...IN_THE_WATER,
] as const

/**
 * Answers without a column of their own. Both apps keep them as an entry
 * among the medical conditions, where a crew must not read them as one: they
 * are said with the age and the size. Only whether the entry is there is
 * asked for, never the list, which is medical.
 */
export const SIDE_NOTES = {
  age_estimated: 'age is an estimate',
  child_size: 'body size: child',
  age_child: 'age group: child',
  age_adult: 'age group: adult',
  age_over_65: 'age group: over 65',
} as const
export type SideNote = keyof typeof SIDE_NOTES

export const hasNote = (row: Record<string, unknown>, note: SideNote): boolean =>
  typeof row[note] === 'boolean' ? row[note] : Array.isArray(row.medical_conditions) && row.medical_conditions.includes(SIDE_NOTES[note])

/** Added to a person's medical conditions. What is there already is not on this phone, and stays. */
export const ADD_CONDITIONS = 'add_conditions'
export const ADD_MEDICAL_NOTE = 'add_medical_note'

/** The list with this change of a person's row in it, or null when the change is not about it. */
export function conditionsWith(now: readonly string[], patch: Record<string, unknown>): string[] | null {
  const notes = (Object.keys(SIDE_NOTES) as SideNote[]).filter((n) => typeof patch[n] === 'boolean')
  const codes = (patch[ADD_CONDITIONS] ?? []) as string[]
  const said = patch[ADD_MEDICAL_NOTE] as string | undefined
  if (notes.length === 0 && codes.length === 0 && !said) return null
  const isNote = (x: string) => x.startsWith('notes: ')
  const list = now.filter((x) => !notes.some((n) => SIDE_NOTES[n] === x))
  const noted = [...list.filter(isNote).map((x) => x.slice(7)), ...(said ? [said] : [])]
  return [
    ...codes.filter((c) => !list.includes(c)),
    ...list.filter((x) => !said || !isNote(x)),
    ...(said ? [`notes: ${[...new Set(noted)].join('; ')}`] : []),
    ...notes.filter((n) => patch[n] === true).map((n) => SIDE_NOTES[n]),
  ]
}

/** One person as the database has them. */
export interface VictimRow {
  id: string
  incident_id: string
  created_at: string
  [column: string]: unknown
}

/** A person as the form shows them. */
export function draftOf(stored: Record<string, unknown>): VictimDraft {
  const row = { ...stored, ...inFeetAndPounds(stored) } as Record<string, unknown>
  const draft = Object.fromEntries(
    Object.entries(EMPTY_VICTIM).map(([k, empty]) => [
      k,
      empty === null ? (row[k] ?? null) : typeof empty === 'boolean' ? row[k] === true : String(row[k] ?? ''),
    ]),
  ) as unknown as VictimDraft
  return { ...draft, status: draft.status || 'missing' }
}

const HEIGHT = ['height_ft', 'height_in', 'height_cm']
const WEIGHT = ['weight_lbs', 'weight_kg']

/** What the crew changed on the form, and nothing else: the row is shared. */
export function victimChanges(before: VictimDraft, after: VictimDraft): Record<string, unknown> {
  const [a, b] = [victimRow(before, ''), victimRow(after, '')]
  const changed = new Set(Object.keys(b).filter((k) => b[k] !== a[k]))
  // One measure: "11 inches" on its own, on a row that has none of it, is no height.
  for (const set of [HEIGHT, WEIGHT]) if (set.some((k) => changed.has(k))) set.forEach((k) => changed.add(k))
  return Object.fromEntries(Object.entries(b).filter(([k]) => changed.has(k)))
}

/** When and where a person was found. Position null: not known, which is not a place. */
export interface FoundAt {
  at: string
  position: { lat: number; lon: number } | null
}

/** The columns for "found" (or, with `missing`, for taking that back). */
export function foundPatch(status: string, found: FoundAt | null): Record<string, unknown> {
  const f = status === 'missing' ? null : found
  return {
    status,
    located_at: f?.at ?? null,
    located_lat: f?.position?.lat ?? null,
    located_lng: f?.position?.lon ?? null,
  }
}

/** When and where a person was found, from their row; null while they are missing. */
export function foundOf(row: Record<string, unknown>): { at: string | null; position: { lat: number; lon: number } | null } | null {
  if (!row.status || row.status === 'missing') return null
  const has = row.located_lat != null && row.located_lng != null
  const position = has ? { lat: Number(row.located_lat), lon: Number(row.located_lng) } : null
  return { at: row.located_at ? String(row.located_at) : null, position }
}

/** The found form, read: the columns to write, or what is wrong with it in words. */
export function readFound(
  form: { status: string; at: string; where: { lat: number; lon: number } | null },
  nowMs: number,
): { patch: Record<string, unknown> } | { problem: string } {
  if (!form.status) return { problem: 'Choose what happened.' }
  if (form.status === 'missing') return { patch: foundPatch('missing', null) }
  const at = isoOrNull(form.at)
  if (!at) return { problem: 'Type the time.' }
  // A minute for a clock that is a little off.
  if (Date.parse(at) > nowMs + 60_000) return { problem: 'That time is in the future.' }
  const { where } = form
  if (where && !(Number.isFinite(where.lat) && Number.isFinite(where.lon))) {
    return { problem: 'Type the position, tap "Use my location", or choose "Not known".' }
  }
  return { patch: foundPatch(form.status, { at, position: where }) }
}

/** What to call one of several people. */
export const personName = (row: Record<string, unknown>, index: number): string =>
  String(row.name ?? '').trim() || `Person ${index + 1}`

/** The people still in the water: not rescued, recovered or out by themselves. */
export const inTheWater = (people: VictimRow[]): VictimRow[] =>
  people.filter((p) => ['missing', 'located'].includes(String(p.status ?? 'missing')))

/** The life jackets this app has a row of its own for in its drift table (lib/sar). The same as at command. */
const JACKET_DRIFTS_AS: Partial<Record<JacketCode, string>> = {
  type_i: 'person_sitting', type_ii: 'person_sitting', type_iii: 'person_with_pfd', type_v: 'person_with_pfd', none: 'person_in_water',
}

/** What the life jacket answers say is drifting. Undefined: not known, or not the same for everybody still in the water. */
export function driftsAs(people: VictimRow[]): string | undefined {
  const said = new Set(inTheWater(people).map((p) => JACKET_DRIFTS_AS[jacketOf(p)]))
  return said.size === 1 ? [...said][0] : undefined
}

/**
 * What the life jacket answers leave open for the drift, in words. Null: they
 * say it (`driftsAs`).
 */
export function driftNotSaid(people: VictimRow[]): { missing: string } | { why: string } | null {
  if (driftsAs(people)) return null
  const left = inTheWater(people)
  const said = new Set<JacketCode>(left.length > 0 ? left.map(jacketOf) : ['unknown'])
  if (said.has('unknown')) return { missing: said.size > 1 ? 'for everybody whether they wear a life jacket' : 'whether they wear a life jacket' }
  if (said.has('worn')) return { missing: said.size > 1 ? 'for everybody what kind of life jacket they wear' : 'what kind of life jacket they wear' }
  if (said.size > 1) return { why: 'They do not all wear the same life jacket, so they do not drift the same.' }
  return { why: said.has('type_iv') ? 'The drift table has no figures for somebody who holds on to a throwable.' : 'The drift table has no figures for an inflatable life jacket.' }
}

const word = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')

/** What is known about a person that changes how long they live, read as command reads the row. */
export function factsOf(row: Record<string, unknown>, waveHeightFt: number | null = null): Facts {
  const { height_ft, height_in, weight_lbs } = inFeetAndPounds(row)
  const [age, heightIn, weightLb] = [row.age, Number(height_ft ?? 0) * 12 + Number(height_in ?? 0), Number(weight_lbs ?? 0)]
  const sea = word(row.sea_state)
  const build = hasNote(row, 'child_size') ? 'child' : ({ thin: 'small', average: 'average', heavy: 'large' } as const)[word(row.body_type) as 'thin']
  const swimwear = ['swimsuit_top', 'none'].includes(word(row.upper_clothing)) && word(row.lower_clothing) !== 'wetsuit_bottom'
  return {
    conscious: row.consciousness === 'conscious' || row.consciousness === 'unconscious' ? row.consciousness : undefined,
    state: word(row.victim_state) || undefined,
    activity: word(row.water_activity) || undefined,
    sea: sea && sea !== 'unknown' ? sea : waveHeightFt === null ? undefined : seaFrom(waveHeightFt),
    clothing: word(row.clothing_type) || (swimwear ? 'none' : undefined),
    age: age === null || age === undefined || age === '' || !Number.isFinite(Number(age)) ? undefined : Math.trunc(Number(age)),
    ageGroup: hasNote(row, 'age_child') ? 'child' : hasNote(row, 'age_over_65') ? 'over_65' : undefined,
    build,
    heightIn: heightIn || undefined,
    weightLb: weightLb || undefined,
  }
}

/** The water, as far as it is known. Null: not known. */
export interface InWater {
  waterTempC: number | null
  elapsedMinutes: number | null
  waveHeightFt: number | null
}

export interface LeastTime {
  jacket: JacketCode
  facts: Facts
  /** Whose time this is, when there are several people. */
  who: string | null
  /** Null: the water or the time is not known. */
  estimate: SurvivalEstimate | null
  /** The longest time of the others, when this one has none left: his words alone would read as if they were for all. */
  others: string | null
}

/** Everybody who was reported and is not on the list: nobody has said anything about them. */
const NOT_LISTED: VictimRow = { id: '', incident_id: '', created_at: '' }

const noTime = (e: SurvivalEstimate | null) => e?.window === 'past' || e?.window === 'airway'

/**
 * Who the survival clock runs for: of the people not yet out of the water,
 * those with the least time, in command's order. Unconscious people come
 * first, then no life jacket, then nobody has said, then the shortest window.
 * Null when there is nobody left to run it for. `notListed`: people who were
 * reported and are not on the list. Nothing is known about them, so they often
 * have the least time of all.
 */
export function leastTime(people: VictimRow[], water: InWater = { waterTempC: null, elapsedMinutes: null, waveHeightFt: null }, notListed = 0): LeastTime | null {
  const { waterTempC, elapsedMinutes, waveHeightFt } = water
  const inWater = people.length > 0 ? inTheWater(people) : [{} as VictimRow]
  const rows = notListed > 0 ? [...inWater, NOT_LISTED] : inWater
  const number = (list: { row: VictimRow }[]) => list.reduce((n, p) => n + (p.row === NOT_LISTED ? notListed : 1), 0)
  const each = rows.map((row) => {
    const [jacket, facts] = [jacketOf(row), factsOf(row, waveHeightFt)]
    const estimate = waterTempC !== null && elapsedMinutes !== null ? survivalEstimate({ waterTempC, elapsedMinutes, jacket, facts }) : null
    return { row, jacket, facts, estimate, order: orderOf(jacket, facts, estimate) }
  })
  const sorted = [...each].sort((a, b) => compare(a.order, b.order))
  const worst = sorted[0]
  if (!worst) return null
  const same = (p: typeof worst) => compare(p.order, worst.order) === 0 && JSON.stringify(p.estimate) === JSON.stringify(worst.estimate)
  const alike = each.filter(same)
  const inTime = noTime(worst.estimate) ? sorted.filter((p) => !noTime(p.estimate)) : []
  const longest = inTime[inTime.length - 1]?.estimate
  const words = longest && (longest.noJacket && !longest.faceDown ? `can drown ${isCold(longest.waterTempF) ? 'at any moment' : 'as soon as they tire'}` : timeLeftText(longest, elapsedMinutes!))
  return {
    jacket: worst.jacket,
    facts: worst.facts,
    who: people.length + notListed <= 1 ? null
      : alike.length > 1 ? `${number(alike)} of ${people.length + notListed} people`
      : worst.row !== NOT_LISTED ? personName(worst.row, people.indexOf(worst.row))
      : notListed === 1 || inWater.length === 0 ? 'somebody not on the list' : `${notListed} people not on the list`,
    estimate: worst.estimate,
    others: words ? `${number(inTime)} other${number(inTime) === 1 ? '' : 's'}: ${words[0].toLowerCase()}${words.slice(1)}` : null,
  }
}

const RISKS = ['extreme', 'very high', 'high', 'moderate', 'low']
/** Who comes first, by one number after the other. */
function orderOf(jacket: JacketCode, facts: Facts, e: SurvivalEstimate | null): number[] {
  const down = faceDownOf(jacket, facts)
  const first = down === 'nothing' ? 0 : down === 'maybe' ? 1 : pfdOf(jacket) === 'yes' ? 4 : jacket === 'unknown' ? 3 : 2
  const timed = e && e.faceDown !== 'nothing' ? [e.survivalMax, e.survivalMin] : [0, 0]
  return [first, ...timed, e ? RISKS.indexOf(e.drowning) : 0]
}
const compare = (a: number[], b: number[]): number => {
  const i = a.findIndex((n, k) => n !== b[k])
  return i < 0 ? 0 : a[i] - b[i]
}

/** What was typed on the form and is not saved: the boxes that differ from what it opened with. */
export function typedOn(opened: VictimDraft, now: VictimDraft): Partial<VictimDraft> {
  return Object.fromEntries(
    Object.entries(now).filter(([k, v]) => v !== opened[k as keyof VictimDraft]),
  ) as Partial<VictimDraft>
}

/** Is there anything here worth writing a row for? */
export function victimIsEmpty(v: VictimDraft): boolean {
  return (
    Object.entries(v).filter(([k, value]) => {
      if (k === 'status') return false
      return typeof value === 'string' ? value.trim() !== '' : value === true
    }).length === 0
  )
}

/** Nobody has said anything about this person yet. */
export const nothingKnown = (row: Record<string, unknown>): boolean =>
  victimIsEmpty(draftOf(row)) && !IN_THE_WATER.some((c) => row[c] && row[c] !== 'unknown') && !(Object.keys(SIDE_NOTES) as SideNote[]).some((n) => hasNote(row, n))

function num(text: string): number | null {
  const t = text.trim()
  if (t === '') return null
  const n = Number(t)
  // `Number('')` is 0 and `Number('abc')` is NaN — an empty box must not
  // become a five-year-old, which is the same refusal `parseCoord` makes.
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

function text(value: string): string | null {
  const t = value.trim()
  return t === '' ? null : t
}

/**
 * The row the command system reads.
 *
 * Empty boxes become SQL null rather than empty strings: their dashboard
 * renders what is present, and `''` is present. A choice left at "Not
 * recorded" is likewise null, never the literal — which is also the only way
 * to satisfy the CHECK constraints, since `''` is not one of the values they
 * allow.
 */
export function victimRow(
  v: VictimDraft,
  incidentId: string,
): Record<string, unknown> {
  return {
    incident_id: incidentId,
    name: text(v.name),
    age: num(v.age),
    gender: text(v.gender),
    height_ft: num(v.height_ft),
    height_in: num(v.height_in),
    height_cm: cmOf(num(v.height_ft), num(v.height_in)),
    height_estimated: v.height_estimated,
    weight_lbs: num(v.weight_lbs),
    weight_kg: kgOf(num(v.weight_lbs)),
    weight_estimated: v.weight_estimated,
    body_type: text(v.body_type),
    hair_color: text(v.hair_color),
    upper_clothing: text(v.upper_clothing),
    upper_clothing_color: text(v.upper_clothing_color),
    lower_clothing: text(v.lower_clothing),
    lower_clothing_color: text(v.lower_clothing_color),
    clothing_type: text(v.clothing_type),
    has_life_jacket: v.has_life_jacket,
    life_jacket_type: text(v.life_jacket_type),
    life_jacket_color: text(v.life_jacket_color),
    // Not ticked is not "no".
    life_jacket_has_reflective: v.life_jacket_has_reflective || null,
    swimming_ability: text(v.swimming_ability),
    intoxication_level: text(v.intoxication_level),
    injuries: text(v.injuries),
    status: v.status || 'missing',
  }
}

/** A person as a new row at command: every answer this phone has, and the entries that are not on a column. */
export function victimForHandoff(row: Record<string, unknown>, incidentId: string): Record<string, unknown> {
  const more = [...IN_THE_WATER, 'located_at', 'located_lat', 'located_lng']
  const notes = (Object.keys(SIDE_NOTES) as SideNote[]).filter((n) => hasNote(row, n)).map((n) => SIDE_NOTES[n])
  return {
    ...victimRow(draftOf(row), incidentId),
    ...Object.fromEntries(more.filter((c) => row[c] != null).map((c) => [c, row[c]])),
    ...(notes.length > 0 ? { medical_conditions: notes } : {}),
  }
}

/**
 * What a field save changes on a victim row that already exists.
 *
 * The row is shared: the command wizard writes the same table, often the
 * name, age and build while the crew is still typing clothing colours on a
 * boat out of signal. The full row from `victimRow` carries a null for every
 * box this phone left empty, and writing it would erase what command had
 * entered — an empty box here means "not filled in on this phone", not
 * "remove it". So only what the crew actually has is sent: text and numbers
 * that are filled in, a yes on a checkbox (with its "estimated" flag riding
 * along with the number it qualifies), and a status other than the default.
 * Corrections still land; nothing command typed is blanked.
 */
export function victimUpdatePatch(
  v: VictimDraft,
  incidentId: string,
): Record<string, unknown> {
  const full = victimRow(v, incidentId)
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(full)) {
    if (k === 'incident_id') continue
    if (val === null || val === undefined || val === false) continue
    if (k === 'status' && val === 'missing') continue
    out[k] = val
  }
  // An "estimated" flag belongs to its number: sent with it, never alone.
  if (full.height_ft != null || full.height_in != null) out.height_estimated = full.height_estimated
  else delete out.height_estimated
  // "No life jacket" is the two columns together.
  if (full.life_jacket_type === 'none') out.has_life_jacket = false
  if (full.weight_lbs != null) out.weight_estimated = full.weight_estimated
  else delete out.weight_estimated
  return out
}

/** One line for the card: what a crew would say over the radio. `row`: the person it is, for the side notes. */
export function victimSummary(v: VictimDraft, row: Record<string, unknown> = {}): string {
  const bits: string[] = []
  if (v.name.trim()) bits.push(v.name.trim())
  const age = v.age.trim()
  const who = [age && hasNote(row, 'age_estimated') ? `about ${age}` : age, v.gender].filter(Boolean)
  if (who.length > 0) bits.push(who.join(' '))
  if (!age) bits.push(...(['age_child', 'age_adult', 'age_over_65'] as const).filter((n) => hasNote(row, n)).map((n) => SIDE_NOTES[n].slice(11)))
  if (hasNote(row, 'child_size')) bits.push('child size')
  if (v.height_ft.trim()) {
    bits.push(`${v.height_ft.trim()}'${v.height_in.trim() || '0'}"`)
  }
  if (v.weight_lbs.trim()) bits.push(`${v.weight_lbs.trim()} lb`)
  const wearing = [
    [v.upper_clothing_color, v.upper_clothing].filter((s) => s.trim()).join(' '),
    [v.lower_clothing_color, v.lower_clothing].filter((s) => s.trim()).join(' '),
  ].filter(Boolean)
  if (wearing.length > 0) bits.push(wearing.join(', '))
  // Said last and said plainly, because it is the thing that changes how the
  // search is run.
  const worn = pfdOf(jacketOf(v))
  bits.push(worn === 'yes' ? 'life jacket ON' : worn === 'no' ? 'NO life jacket' : 'life jacket not known')
  return bits.join(' · ')
}
