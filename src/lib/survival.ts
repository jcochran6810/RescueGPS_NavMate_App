/**
 * Survival in the water: the command system's model, worked out here so that
 * it answers without signal.
 *
 * What is known about a person goes in: the water, the time they have been in,
 * the life jacket, and age, build, clothing, sea and condition where somebody
 * has said. What nobody has said is left out and never guessed. The table, the
 * figures and the words are the command system's (its utils/survival.js and
 * utils/survivalOutlook.js): one person must not have two survival times.
 * survival.shared.test.ts and survivalWords.test.ts hold them to it with cases
 * that command's own code worked out.
 *
 * Drowning kills faster than the cold. Without a life jacket, or when nobody
 * knows, there is no countdown: they drown when they tire, whatever the cold
 * still allows.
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

/** What is known about somebody in the water besides the jacket. Left out: nobody has said, and nothing is added or taken off. */
export interface Facts {
  conscious?: 'conscious' | 'unconscious'
  /** `victims.victim_state`: calm, panicked, injured, unconscious. */
  state?: string
  /** `victims.water_activity`: swimming, struggling, help, huddle, floating. */
  activity?: string
  /** calm, moderate, rough or breaking. */
  sea?: string
  clothing?: string
  age?: number
  /** When there is no age. */
  ageGroup?: 'child' | 'over_65'
  build?: 'child' | 'small' | 'average' | 'large'
  heightIn?: number
  weightLb?: number
}

/*
 * What changes the times, and by how much: [time to exhaustion, short end of
 * the window, steps up in the risk of drowning]. RescueGPS estimates, not
 * published figures. They bring the short end forward and never move the long
 * end past the table: a crew would read time to spare that nobody published.
 * Only an immersion suit does (`survivalEstimate`).
 */
type Change = readonly [exhaustion: number, survival: number, drowning: number]
const NO_CHANGE: Change = [1, 1, 0]
const JACKET: Record<string, Change> = { none: [0.55, 0.5, 0], type_i: [1, 1.3, -2], type_ii: [1, 1.2, -1], type_iii: [1, 1.15, 0] }
const ACTIVITY: Record<string, Change> = { swimming: [0.7, 0.8, 0], struggling: [0.6, 0.85, 0], help: [1, 1.3, 0], huddle: [1, 1.3, 0] }
const STATE: Record<string, Change> = { panicked: [0.5, 0.8, 1], injured: [0.6, 0.75, 1], unconscious: [0, 0.5, 2] }
const SEA: Record<string, Change> = { moderate: [1, 0.9, 0], rough: [1, 0.8, 1], breaking: [1, 0.7, 2] }
const CLOTHING: Record<string, Change> = { immersion_suit: [1, 3, 0], heavy: [1, 1.3, 0], normal: [1, 1.1, 0], none: [1, 0.7, 0] }
const BUILD: Record<string, Change> = { child: [1, 0.7, 0], small: [1, 0.8, 0], large: [1, 1.1, 0] }

function ageChange({ age, ageGroup }: Facts): Change {
  const by = age === undefined ? (ageGroup === 'over_65' ? 0.75 : 1) : age < 5 ? 0.5 : age < 12 ? 0.65 : age < 18 ? 0.85 : age < 50 ? 1 : age < 65 ? 0.9 : age < 75 ? 0.75 : 0.6
  return [by, by, 0]
}

function buildChange(f: Facts): Change {
  if (f.heightIn && f.weightLb) {
    const bmi = (f.weightLb / f.heightIn ** 2) * 703
    return [1, bmi < 18.5 ? 0.75 : bmi < 25 ? 1 : bmi < 30 ? 1.1 : 1.15, 0]
  }
  const child = (f.age !== undefined ? f.age < 12 : f.ageGroup === 'child') && (!f.build || f.build === 'average')
  return BUILD[child ? 'child' : (f.build ?? '')] ?? NO_CHANGE
}

/** The sea as the model reads it, from a wave height in feet. */
export const seaFrom = (waveHeightFt: number): string =>
  waveHeightFt < 1 ? 'calm' : waveHeightFt < 4 ? 'moderate' : waveHeightFt < 8 ? 'rough' : 'breaking'

/** Unconscious, awake, or nobody has said. What somebody saw them do counts before the other answer. */
const consciousOf = ({ state, conscious }: Facts) =>
  state && state !== 'unknown' ? (state === 'unconscious' ? 'unconscious' : 'conscious') : conscious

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

/** Above 20 °C the cold does not set the limit (IMO MSC.1/Circ.1594). */
export const WARM_WATER_F = 68

export type ImmersionPhase =
  | 'cold_shock'
  | 'swim_failure'
  | 'hypothermia'
  | 'beyond_estimate'

export type DrowningRisk = 'low' | 'moderate' | 'high' | 'very high' | 'extreme'

export interface SurvivalEstimate {
  waterTempF: number
  /** Cold shock applies below 77 °F (25 °C). */
  coldWater: boolean
  phase: ImmersionPhase
  phaseLabel: string
  /** What kills first right now. */
  primaryThreat: 'drowning' | 'hypothermia'
  /** How likely they are to drown, whatever the water temperature. Our own estimate. */
  drowning: DrowningRisk
  /**
   * Nothing is known to hold them up: no life jacket, one held and not worn, or
   * nobody has said. They drown when they tire, so they get no countdown.
   */
  noJacket: 'none' | 'not_known' | null
  /** Without a life jacket: from when they can be too tired to stay up, minutes in the water. */
  tiredFromMin: number
  /** Unconscious: with nothing to hold their face up, or with a jacket that may not. */
  faceDown: FaceDown
  /** An immersion suit, which makes the window longer than the table. */
  suit: boolean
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
  /** Unconscious, and nothing holds their face up: no time can be given. */
  | 'airway'

type FaceDown = 'nothing' | 'maybe' | null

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

const isUnprotected = (jacket: JacketCode) => jacket === 'none' || jacket === 'type_iv'

/** Unconscious people drown where nothing holds their face out of the water. Only a Type I is made to turn them over. */
export function faceDownOf(jacket: JacketCode, facts: Facts): FaceDown {
  if (consciousOf(facts) !== 'unconscious') return null
  return isUnprotected(jacket) ? 'nothing' : jacket === 'type_i' ? null : 'maybe'
}

const noJacketOf = (jacket: JacketCode): SurvivalEstimate['noJacket'] =>
  WORN.has(jacket) ? null : isUnprotected(jacket) ? 'none' : 'not_known'

/** The risk of drowning, 0 to 10. Our own scale, the same as at command. */
function drowningScore(p: { jacket: JacketCode; facts: Facts; steps: number; coldShock: boolean; elapsed: number; tiredFrom: number; tiredBy: number }): number {
  const worn = WORN.has(p.jacket)
  const conscious = consciousOf(p.facts)
  if (faceDownOf(p.jacket, p.facts) === 'nothing') return 10
  let score = (p.coldShock ? (worn ? 6 : 10) : worn ? 4 : 7) + p.steps
  if (conscious !== 'unconscious') {
    // Who can no longer help themselves may not keep their face clear.
    const tired = p.elapsed >= p.tiredBy ? 3 : p.elapsed >= p.tiredFrom ? 1 : 0
    score = worn ? score + tired : Math.max(score, Math.min(8, score + tired))
  }
  const turned = p.jacket === 'type_i'
  const least = conscious === 'unconscious' ? (turned ? 5 : 8) : conscious === 'conscious' ? 0 : turned ? 3 : 5
  return Math.min(10, Math.max(score, least))
}
const riskOf = (score: number): DrowningRisk =>
  score >= 9 ? 'extreme' : score >= 7 ? 'very high' : score >= 5 ? 'high' : score >= 3 ? 'moderate' : 'low'

/** The survival clock. `elapsedMinutes` is time since the person went in. */
export function survivalEstimate(input: {
  waterTempC: number
  elapsedMinutes: number
  jacket: JacketCode
  facts?: Facts
}): SurvivalEstimate {
  const { jacket, facts = {} } = input
  // Rounded, so that 40 °F typed and stored in Celsius is still 40 °F and
  // not a hair over it, in the next row of the table.
  const waterTempF = Math.round(cToF(input.waterTempC) * 100) / 100
  const coldWater = waterTempF < 77
  const row = BASELINE.find((r) => waterTempF <= r.maxTempF)!
  const elapsed = Math.max(0, input.elapsedMinutes)

  const state = facts.state && facts.state !== 'unknown' ? facts.state : (facts.conscious === 'unconscious' ? 'unconscious' : '')
  const changes = [
    JACKET[jacket], ACTIVITY[facts.activity ?? ''], STATE[state], SEA[facts.sea ?? ''], CLOTHING[facts.clothing ?? ''], ageChange(facts), buildChange(facts),
  ].map((c) => c ?? NO_CHANGE)
  const together = (i: 0 | 1) => changes.reduce((product, c) => product * c[i], 1)
  // Nothing of "no limit" is nothing (Infinity * 0 is NaN).
  const times = (minutes: number, by: number) => (by === 0 ? 0 : Math.round(minutes * by))

  const exhaustion = together(0)
  const functionalMin = times(row.exhaustionMin, exhaustion)
  const functionalMax = times(row.exhaustionMax, exhaustion)
  const suit = facts.clothing === 'immersion_suit'
  const survival = suit ? together(1) : Math.min(1, together(1))
  const survivalMin = times(row.survivalMin, survival)
  const survivalMax = Math.max(times(row.survivalMax, survival), row.survivalMax)

  const faceDown = faceDownOf(jacket, facts)
  const window: SurvivalWindow =
    faceDown === 'nothing' || (faceDown === 'maybe' && survivalMin === NO_LIMIT)
      ? 'airway'
      : survivalMin === NO_LIMIT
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

  const score = drowningScore({
    jacket, facts, elapsed,
    steps: changes.reduce((sum, c) => sum + c[2], 0),
    coldShock: coldWater && elapsed <= 3,
    tiredFrom: functionalMin,
    tiredBy: functionalMax,
  })
  const noJacket = noJacketOf(jacket)
  // Drowning comes before the cold in the first half hour, wherever nothing is
  // known to hold them up, for whoever may no longer keep their face clear,
  // and in water where the cold does not set the limit.
  const early = phase === 'cold_shock' || phase === 'swim_failure'
  const primaryThreat = early || score >= 7 || consciousOf(facts) === 'unconscious' || noJacket || waterTempF > WARM_WATER_F ? 'drowning' : 'hypothermia'

  return {
    waterTempF,
    coldWater,
    phase,
    phaseLabel:
      phase === 'hypothermia' && !coldWater
        ? 'Cold does not set the limit in water this warm. Drowning, tiredness and thirst do.'
        : phase === 'hypothermia' && primaryThreat === 'drowning'
          ? 'Drowning is the danger now, before the cold.'
          : PHASE_LABELS[phase],
    primaryThreat,
    drowning: riskOf(score),
    noJacket,
    tiredFromMin: times(row.exhaustionMin, jacket === 'none' ? exhaustion : exhaustion * JACKET.none[0]),
    faceDown,
    suit,
    functionalMin,
    functionalMax,
    survivalMin,
    survivalMax,
    remainingMinutes: Math.max(0, survivalMax - elapsed),
    window,
  }
}

const FACE_UP = 'something keeps their face out of the water'

/** In cold water the first breath and the first minutes drown them already. */
export const isCold = (waterTempF: number): boolean => waterTempF <= WARM_WATER_F

/**
 * Without a life jacket there is no time to spare, and no countdown is given.
 * In cold water they can drown at any moment, in warm water when they tire.
 * Never a time from which: before it is not safe.
 */
function noJacketText(who: 'none' | 'not_known', cold = false, fromMin = NO_LIMIT, elapsedMinutes = 0): string {
  const [head, they] = who === 'none' ? ['No life jacket', 'they'] : ['Life jacket not known', 'without one they']
  if (elapsedMinutes >= fromMin) return `${head}: ${they} may be too tired to stay up by now and can drown at any moment`
  if (cold) return `${head}: ${who === 'none' ? 'in' : 'without one, in'} water this cold they can drown at any moment`
  return `${head}: ${they} can drown as soon as they tire`
}

/** The time left, in the words the command system uses. */
export function timeLeftText(est: SurvivalEstimate, elapsedMinutes: number): string {
  if (est.window === 'airway') return est.faceDown === 'nothing' ? 'Can drown in minutes: search and resuscitate at once' : `Can drown now unless ${FACE_UP}`
  if (est.window === 'past') return PAST_TABLE
  if (est.noJacket && !est.faceDown) return noJacketText(est.noJacket, isCold(est.waterTempF), est.tiredFromMin, elapsedMinutes)
  if (est.window === 'no_limit') return 'The cold sets no limit. Drowning is the danger'
  const text =
    est.window === 'open_ended'
      ? 'The table gives no end. Some die sooner'
      : // A published figure, never a promise of time that is left.
        Number.isFinite(est.remainingMinutes)
        ? `Up to ${formatSurvivalMinutes(est.remainingMinutes)} left`
        : `The table gives ${formatSurvivalMinutes(est.survivalMin)} or more. Some die sooner`
  // The danger of minutes first, then the hours that count only without it.
  return est.faceDown ? `Can drown now unless ${FACE_UP}. If it does: ${text[0].toLowerCase()}${text.slice(1)}` : text
}

/**
 * The danger where no time can be worked out. Not knowing the water or the
 * time does not take it away. Null: nobody has said anything that shows one.
 */
export function dangerWithoutTime(jacket: JacketCode, facts: Facts, missing: string, cold = false): string | null {
  const faceDown = faceDownOf(jacket, facts)
  if (faceDown === 'nothing') return 'Can drown in minutes: search and resuscitate at once'
  if (faceDown === 'maybe') return `Can drown now unless ${FACE_UP}. ${missing}`
  return noJacketOf(jacket) === 'none' ? `${noJacketText('none', cold)}. ${missing}` : null
}

/** What command says to do about somebody unconscious, or null. */
export const unconsciousNote = (faceDown: FaceDown): string | null =>
  faceDown === 'nothing'
    ? 'No time can be given: they are unconscious with no life jacket to hold their face out of the water, and can drown in minutes. Something else may be holding them up. Search, and resuscitate at once.'
    : faceDown === 'maybe'
      ? `They are unconscious. Any time shown counts only if ${FACE_UP}; if not, they can drown in minutes. Search, and resuscitate at once.`
      : null

/**
 * The colour, the same as at command. Red wherever drowning comes before the
 * cold, and past the table; green only before the short end of the window.
 */
export type SurvivalTone = 'danger' | 'caution' | 'good'
export function toneOf(est: SurvivalEstimate): SurvivalTone {
  if (est.noJacket || est.faceDown || est.window === 'past' || est.window === 'airway' || est.drowning === 'very high' || est.drowning === 'extreme') return 'danger'
  return est.window === 'within' ? 'good' : 'caution'
}

/** "1 h to 6 h", "3 h or more", "not set by the cold". */
export function formatSurvivalRange(min: number, max: number): string {
  if (!Number.isFinite(min)) return 'not set by the cold'
  return Number.isFinite(max)
    ? `${formatSurvivalMinutes(min)} to ${formatSurvivalMinutes(max)}`
    : `${formatSurvivalMinutes(min)} or more`
}

/** Minutes as "2 h", "3 h 35 min", "45 min": to the minute, so it is never more time than command gives. */
export function formatSurvivalMinutes(min: number): string {
  if (!Number.isFinite(min)) return 'not set by the cold'
  const whole = Math.max(0, Math.round(min))
  const [h, m] = [Math.floor(whole / 60), whole % 60]
  return [h > 0 && `${h} h`, (m > 0 || h === 0) && `${m} min`].filter(Boolean).join(' ')
}
