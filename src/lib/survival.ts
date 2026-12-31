/**
 * Cold-water survival clock: the field cut of RescueGPS's survivability model
 * (v3.0, three clocks: airway, exhaustion, hypothermia).
 *
 * Simplified on purpose to the three things a coxswain actually knows:
 * water temperature, how long the person has been in, and whether they had a
 * life jacket. The full model's other multipliers (age, body, clothing, sea
 * state, activity) need answers a field crew rarely has; leaving them out
 * keeps the clock honest instead of precise-looking. With those answers left
 * out, both systems give the same figures: the table, the life jackets and
 * the words for the time left are the command system's
 * (frontend/src/utils/survival.js, survivalOutlook.js), and
 * survival.shared.test.ts holds them to it.
 *
 * The governing rule carries over verbatim: drowning kills faster than
 * hypothermia, so airway risk (cold shock, then swim failure) always
 * outranks the temperature clock. That is why the phase line is shown above
 * the time estimate.
 */

/** Is a life jacket worn? 'unknown' when nobody has said: never read as 'no'. */
export type PfdStatus = 'yes' | 'no' | 'unknown'

/** The life jacket as both systems keep it (`victims.life_jacket_type`). */
export type JacketCode =
  | 'none'
  | 'type_i'
  | 'type_ii'
  | 'type_iii'
  | 'type_v'
  | 'inflatable'
  /** Worn, type not known. */
  | 'worn'
  /** A throwable: held, not worn. */
  | 'type_iv'
  | 'unknown'

/** The table's name on screen. It is general boating guidance, not a planning table. */
export const SURVIVAL_SOURCE =
  'Coast Guard table "How hypothermia affects most adults" (PFD Selection, Use, Wear & Care)'

/**
 * Time to exhaustion or unconsciousness, and expected survival, by water
 * temperature, minutes: the table named above. Rows are upper bounds in °F,
 * matched first-fit; RescueGPS's SURVIVAL_TABLE is the same. The figures were
 * read as search text of the page and in life jacket manuals that print it, not
 * on the page itself. Infinity is the table's "indefinite": the cold sets no
 * limit, which is not the same as safe.
 *
 * 70 to 80 °F: the page prints 2 to 12 hours to exhaustion. NOAA's Coast Pilot
 * and the old chart of 33 CFR 181.705 print 3 to 12; the lower, current figure
 * is used. The first row's low end is printed "under 15 minutes".
 */
const NO_LIMIT = Number.POSITIVE_INFINITY
const BASELINE: {
  maxTempF: number
  exhaustionMin: number
  exhaustionMax: number
  survivalMin: number
  survivalMax: number
}[] = [
  { maxTempF: 32.5, exhaustionMin: 0, exhaustionMax: 15, survivalMin: 15, survivalMax: 45 },
  { maxTempF: 40, exhaustionMin: 15, exhaustionMax: 30, survivalMin: 30, survivalMax: 90 },
  { maxTempF: 50, exhaustionMin: 30, exhaustionMax: 60, survivalMin: 60, survivalMax: 180 },
  { maxTempF: 60, exhaustionMin: 60, exhaustionMax: 120, survivalMin: 60, survivalMax: 360 },
  { maxTempF: 70, exhaustionMin: 120, exhaustionMax: 420, survivalMin: 120, survivalMax: 2400 },
  { maxTempF: 80, exhaustionMin: 120, exhaustionMax: 720, survivalMin: 180, survivalMax: NO_LIMIT },
  { maxTempF: NO_LIMIT, exhaustionMin: NO_LIMIT, exhaustionMax: NO_LIMIT, survivalMin: NO_LIMIT, survivalMax: NO_LIMIT },
]

/**
 * What a life jacket does to the window, from the same model: a confirmed one
 * of a known type stretches it, confirmed none halves its short end and cuts
 * the time to exhaustion to 0.55. These are RescueGPS estimates, not
 * published figures. Everything else stays at 1: a jacket whose type is not
 * known has no figure of its own, and "nobody has said" is neither a yes nor
 * a no.
 */
const JACKET_MULT: Record<JacketCode, { functional: number; survival: number }> = {
  none: { functional: 0.55, survival: 0.5 },
  type_i: { functional: 1, survival: 1.3 },
  type_ii: { functional: 1, survival: 1.2 },
  type_iii: { functional: 1, survival: 1.15 },
  type_v: { functional: 1, survival: 1 },
  inflatable: { functional: 1, survival: 1 },
  worn: { functional: 1, survival: 1 },
  type_iv: { functional: 1, survival: 1 },
  unknown: { functional: 1, survival: 1 },
}

/** Does this answer change the times? A jacket of no known type adds nothing. */
export const jacketCounts = (jacket: JacketCode): boolean =>
  JACKET_MULT[jacket].functional !== 1 || JACKET_MULT[jacket].survival !== 1

const WORN = new Set<JacketCode>(['type_i', 'type_ii', 'type_iii', 'type_v', 'inflatable', 'worn'])

/** Worn, not worn, or nobody has said. */
export const pfdOf = (jacket: JacketCode): PfdStatus =>
  jacket === 'none' ? 'no' : WORN.has(jacket) ? 'yes' : 'unknown'

/**
 * The life jacket of a `victims` row, read the way the command system reads
 * it. `has_life_jacket` alone cannot say "no": it starts at false for
 * everybody nobody was asked about. "No" is false together with the type
 * 'none'. Two answers that disagree are 'unknown'.
 */
export function jacketOf(row: object): JacketCode {
  const { has_life_jacket: has, life_jacket_type } = row as { has_life_jacket?: unknown; life_jacket_type?: unknown }
  const type = String(life_jacket_type ?? '') as JacketCode
  if (type === 'none') return has === true ? 'unknown' : 'none'
  if (type === 'type_iv') return has === false ? 'unknown' : 'type_iv'
  if (WORN.has(type) && type !== 'worn') return has === false ? 'unknown' : type
  return has === true ? 'worn' : 'unknown'
}

/**
 * The columns an answer is kept in, together. "Not known" is null, never left
 * out: the column starts at false.
 */
export function jacketColumns(
  answer: PfdStatus,
  before: object = {},
): { has_life_jacket: boolean | null; life_jacket_type: string } {
  if (answer === 'no') return { has_life_jacket: false, life_jacket_type: 'none' }
  const type = String((before as { life_jacket_type?: unknown }).life_jacket_type ?? '')
  return answer === 'yes'
    ? { has_life_jacket: true, life_jacket_type: type === 'none' ? '' : type }
    : { has_life_jacket: null, life_jacket_type: '' }
}

export type ImmersionPhase =
  | 'cold_shock'
  | 'swim_failure'
  | 'hypothermia'
  | 'beyond_estimate'

export interface SurvivalEstimate {
  waterTempF: number
  /** Cold shock applies below 77 °F (25 °C). */
  coldWater: boolean
  phase: ImmersionPhase
  phaseLabel: string
  /** What kills first right now. */
  primaryThreat: 'drowning' | 'hypothermia' | 'exposure'
  /**
   * Time to exhaustion or unconsciousness, minutes. Not how long they can swim
   * or hold on: in cold water that is over much sooner (`handsFailSoon`).
   */
  functionalMin: number
  functionalMax: number
  survivalMin: number
  survivalMax: number
  /**
   * Minutes to the long end of the window, as command counts it. 0 means past
   * it, which is a reason to keep searching with urgency, not to stop.
   * Infinity: the table gives no end.
   */
  remainingMinutes: number
  window: SurvivalWindow
}

/** Where the time in the water falls in the survival window. */
export type SurvivalWindow =
  /** Before its short end. */
  | 'within'
  /** Between its short and long end. */
  | 'inside'
  /** Beyond its long end. */
  | 'past'
  /** Past the short end of a window with no long end. */
  | 'open_ended'
  /** Water this warm has no limit in the table at all. */
  | 'no_limit'

const PHASE_LABELS: Record<ImmersionPhase, string> = {
  cold_shock: 'Cold shock (first 3 minutes): gasping and panic. The risk of drowning is highest now.',
  swim_failure: 'Swim failure (3 to 30 minutes): arms and legs give out long before the body cools.',
  hypothermia: 'After 30 minutes: the body itself is cooling.',
  beyond_estimate: 'The table is general guidance for most adults. Its end is not the end of a search.',
}

/** Longer in the water than the table gives, in command's words. Never a reason to stop. */
export const PAST_TABLE = 'Past the published table. People have lived longer: keep searching'

/**
 * Water of 12 °C (54 °F) or colder: swimming fails after about 10 minutes at
 * 5 °C and 20 at 12 °C (Tipton 2024, Medico-Legal Journal,
 * doi 10.1177/00258172231182601).
 */
export const handsFailSoon = (waterTempF: number): boolean => waterTempF <= 53.6

/** What any time here rests on: the table is about cold, not about breathing. */
export const ONLY_WHILE = 'while they are awake and their face is out of the water'

/**
 * Celsius to Fahrenheit, and back.
 *
 * NavMate *stores* water temperature in Celsius and always will: `water_temp_c`
 * is a contract with the RescueGPS command system — it rides the incident
 * handoff, `field_drift_data` and `simulate_drift_params`, and the USCG
 * survival table underneath this file is indexed in Fahrenheit either way. So
 * these convert at the screen boundary only, in both directions, and the
 * number in the record never changes meaning.
 *
 * Getting the direction wrong on the read path is the dangerous one: a record
 * saved at 21 °C redisplayed as "21 °F" is the difference between shirtsleeves
 * and a survival window measured in minutes.
 */
export function cToF(c: number): number {
  return (c * 9) / 5 + 32
}

export function fToC(f: number): number {
  return ((f - 32) * 5) / 9
}

/** The survival clock. `elapsedMinutes` is time since the person went in. */
export function survivalEstimate(input: {
  waterTempC: number
  elapsedMinutes: number
  jacket: JacketCode
}): SurvivalEstimate {
  // Rounded, so that 40 °F typed and stored in Celsius is still 40 °F and
  // not a hair over it, in the next row of the table.
  const waterTempF = Math.round(cToF(input.waterTempC) * 100) / 100
  const coldWater = waterTempF < 77
  const row = BASELINE.find((r) => waterTempF <= r.maxTempF)!

  const mult = JACKET_MULT[input.jacket]
  const functionalMin = Math.round(row.exhaustionMin * mult.functional)
  const functionalMax = Math.round(row.exhaustionMax * mult.functional)
  const survivalMin = Math.round(row.survivalMin * mult.survival)
  // Our own estimate may move the long end later, never earlier: a published
  // time must not run out sooner because of a figure nobody published.
  const survivalMax = Math.max(row.survivalMax, Math.round(row.survivalMax * mult.survival))

  const elapsed = Math.max(0, input.elapsedMinutes)
  const window: SurvivalWindow =
    survivalMin === NO_LIMIT
      ? 'no_limit'
      : elapsed < survivalMin
        ? 'within'
        : survivalMax === NO_LIMIT
          ? 'open_ended'
          : elapsed > survivalMax
            ? 'past'
            : 'inside'

  const phase: ImmersionPhase =
    window === 'past'
      ? 'beyond_estimate'
      : coldWater && elapsed <= 3
        ? 'cold_shock'
        : coldWater && elapsed <= 30
          ? 'swim_failure'
          : 'hypothermia'

  // Drowning beats hypothermia: in the early phases, and any time there is
  // confirmed no life jacket in cold water, the airway is the primary threat.
  const primaryThreat: SurvivalEstimate['primaryThreat'] =
    phase === 'cold_shock' ||
    phase === 'swim_failure' ||
    (coldWater && input.jacket === 'none')
      ? 'drowning'
      : waterTempF >= 80
        ? 'exposure'
        : 'hypothermia'

  return {
    waterTempF,
    coldWater,
    phase,
    phaseLabel:
      phase === 'hypothermia' && !coldWater
        ? 'Cold does not set the limit in water this warm. Drowning, tiredness and thirst do.'
        : PHASE_LABELS[phase],
    primaryThreat,
    functionalMin,
    functionalMax,
    survivalMin,
    survivalMax,
    remainingMinutes: Math.max(0, survivalMax - elapsed),
    window,
  }
}

/** The time left, in the words the command system uses. */
export function timeLeftText(est: SurvivalEstimate, elapsedMinutes: number): string {
  switch (est.window) {
    case 'past':
      return PAST_TABLE
    case 'no_limit':
    case 'open_ended':
      return `No set limit ${ONLY_WHILE}`
    default:
      return Number.isFinite(est.remainingMinutes)
        ? `Up to ${formatSurvivalMinutes(est.remainingMinutes)} left`
        : `At least ${formatSurvivalMinutes(est.survivalMin - Math.max(0, elapsedMinutes))} more`
  }
}

/** "1 h to 6 h", "3 h or more", "not set by the cold". */
export function formatSurvivalRange(min: number, max: number): string {
  if (!Number.isFinite(min)) return 'not set by the cold'
  return Number.isFinite(max)
    ? `${formatSurvivalMinutes(min)} to ${formatSurvivalMinutes(max)}`
    : `${formatSurvivalMinutes(min)} or more`
}

/** Minutes as "about 2 h", "45 min", "not set by the cold". */
export function formatSurvivalMinutes(min: number): string {
  if (!Number.isFinite(min)) return 'not set by the cold'
  if (Math.round(min) < 60) return `${Math.max(0, Math.round(min))} min`
  const h = min / 60
  // Tenths only where they mean something, and never "1.0 h".
  return `${h < 3 ? Number(h.toFixed(1)) : Math.round(h)} h`
}
