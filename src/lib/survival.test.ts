import { describe, it, expect } from 'vitest'
import {
  survivalEstimate, handsFailSoon, formatSurvivalMinutes, formatSurvivalRange, jacketColumns, jacketOf, pfdOf, timeLeftText, toneOf, dangerWithoutTime, cToF, fToC,
  type Facts, type JacketCode,
} from './survival'

describe('survivalEstimate', () => {
  it('reads the USCG baseline: 50–60 °F water gives 1–6 h survival', () => {
    // 13 °C ≈ 55.4 °F → the ≤60 row: survival 60–360 min.
    const r = survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket: 'unknown' })
    expect(r.survivalMin).toBe(60)
    expect(r.survivalMax).toBe(360)
    // Counted to the long end, as command does; it used to be the middle (210).
    expect(r.remainingMinutes).toBe(360)
  })

  it('no life jacket stretches the printed table; without one the short end comes sooner, never the published long end', () => {
    const yes = survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket: 'type_ii' })
    const no = survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket: 'none' })
    // It was 432: time to spare that nobody published.
    expect([yes.survivalMin, yes.survivalMax]).toEqual([60, 360])
    // It was 180: our own estimate made a published time run out sooner.
    expect(no.survivalMax).toBe(360)
    expect(no.survivalMin).toBe(30)
    expect(no.functionalMax).toBe(Math.round(120 * 0.55))
    // Worn, type not known: no figure of its own, so nothing is added.
    expect(survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket: 'worn' }).survivalMax).toBe(360)
  })

  it('walks the immersion phases: cold shock, swim failure, hypothermia', () => {
    const at = (m: number) =>
      survivalEstimate({ waterTempC: 10, elapsedMinutes: m, jacket: 'worn' }).phase
    expect(at(1)).toBe('cold_shock')
    expect(at(10)).toBe('swim_failure')
    expect(at(60)).toBe('hypothermia')
  })

  it('warm water skips cold shock, and drowning is what kills there', () => {
    // 28 °C = 82.4 °F: above the 77 °F cold-shock threshold and the end of the table.
    const r = survivalEstimate({ waterTempC: 28, elapsedMinutes: 1, jacket: 'unknown' })
    expect(r.coldWater).toBe(false)
    expect(r.phase).toBe('hypothermia')
    expect(r.primaryThreat).toBe('drowning')
    // Up to 68 °F the cold sets the limit for somebody in a life jacket (IMO MSC.1/Circ.1594).
    const threat = (f: number) => survivalEstimate({ waterTempC: fToC(f), elapsedMinutes: 90, jacket: 'worn' }).primaryThreat
    expect([threat(68), threat(68.1)]).toEqual(['hypothermia', 'drowning'])
    expect(r.window).toBe('no_limit')
    // Not "no practical limit": the cold sets none, drowning and thirst do.
    expect(formatSurvivalRange(r.survivalMin, r.survivalMax)).toBe('not set by the cold')
    expect(r.phaseLabel).toContain('Drowning, tiredness and thirst do')
  })

  it('70 to 80 °F: exhausted or unconscious after 2 to 12 hours, as the Coast Guard page prints it', () => {
    // It was 3 to 12, which is NOAA's Coast Pilot. The lower figure is used.
    const r = survivalEstimate({ waterTempC: fToC(75), elapsedMinutes: 0, jacket: 'unknown' })
    expect([r.functionalMin, r.functionalMax]).toEqual([120, 720])
    expect([r.survivalMin, r.survivalMax]).toEqual([180, Number.POSITIVE_INFINITY])
  })

  it('arms and hands fail within minutes up to 12 °C, and no claim is made above it', () => {
    expect([fToC(41), 12, 12.1, 15].map((c) => handsFailSoon(cToF(c)))).toEqual([true, true, false, false])
  })

  it('drowning outranks hypothermia early and whenever there is no PFD in cold water', () => {
    const early = survivalEstimate({ waterTempC: 10, elapsedMinutes: 2, jacket: 'worn' })
    expect(early.primaryThreat).toBe('drowning')
    const noPfd = survivalEstimate({ waterTempC: 10, elapsedMinutes: 90, jacket: 'none' })
    expect(noPfd.primaryThreat).toBe('drowning')
    const late = survivalEstimate({ waterTempC: 10, elapsedMinutes: 45, jacket: 'worn' })
    expect(late.primaryThreat).toBe('hypothermia')
    // 50 °F: exhausted after an hour at the most. A jacket may not keep the face clear then.
    expect(survivalEstimate({ waterTempC: 10, elapsedMinutes: 90, jacket: 'worn' }).primaryThreat).toBe('drowning')
  })

  it('past the estimate it says so rather than counting below zero', () => {
    const r = survivalEstimate({ waterTempC: 2, elapsedMinutes: 600, jacket: 'unknown' })
    expect(r.phase).toBe('beyond_estimate')
    expect(r.remainingMinutes).toBe(0)
    expect(r.window).toBe('past')
  })
})

describe('the time left, in words', () => {
  const words = (waterTempC: number, elapsedMinutes: number, jacket: JacketCode = 'worn', facts: Facts = {}) =>
    timeLeftText(survivalEstimate({ waterTempC, elapsedMinutes, jacket, facts }), elapsedMinutes)
  it('counts to the long end of the window, and never below zero', () => {
    // 55 °F: 1 to 6 h. Two hours in, up to four more.
    expect(words(fToC(55), 120)).toBe('Up to 4 h left')
    expect(words(fToC(55), 400)).toBe('Past the published table. People have lived longer: keep searching')
    // 65 °F, 25 minutes in: 39 h 35 min. It said 40 h, more than there is.
    expect(words(fToC(65), 25)).toBe('Up to 39 h 35 min left')
  })
  it('gives nobody a countdown who has nothing known to hold them up, in cold water or warm', () => {
    // 55 °F: exhausted from 60 minutes, times 0.55 without a jacket: 33.
    expect(words(fToC(55), 20, 'none')).toBe('No life jacket: in water this cold they can drown at any moment')
    expect(words(fToC(55), 33, 'none')).toBe('No life jacket: they may be too tired to stay up by now and can drown at any moment')
    // A throwable is held, not worn. 60 minutes, times 0.55, as without one.
    expect(words(fToC(55), 33, 'type_iv')).toBe(words(fToC(55), 33, 'none'))
    // 65 °F: 120 minutes, times 0.55: 66.
    expect(words(fToC(65), 20, 'unknown')).toBe('Life jacket not known: without one, in water this cold they can drown at any moment')
    expect(words(fToC(65), 66, 'unknown')).toBe('Life jacket not known: without one they may be too tired to stay up by now and can drown at any moment')
    // The cold sets no limit there, and the table no time to tire.
    expect(words(fToC(85), 600, 'none')).toBe('No life jacket: they can drown as soon as they tire')
    for (const f of [33, 45, 55, 65, 72, 86]) {
      for (const min of [5, 60, 600, 4320]) {
        for (const jacket of ['none', 'type_iv', 'unknown'] as const) {
          expect(words(fToC(f), min, jacket)).not.toMatch(/ left| or more|no limit|no end/)
          expect(toneOf(survivalEstimate({ waterTempC: fToC(f), elapsedMinutes: min, jacket }))).toBe('danger')
        }
      }
    }
  })
  it('somebody unconscious has only the time their face stays out of the water', () => {
    const out: Facts = { conscious: 'unconscious' }
    expect(words(fToC(55), 20, 'none', out)).toBe('Can drown in minutes: search and resuscitate at once')
    expect(words(fToC(55), 120, 'worn', out)).toBe('Can drown now unless something keeps their face out of the water. If it does: up to 4 h left')
    expect(words(fToC(85), 120, 'unknown', out)).toBe('Can drown now unless something keeps their face out of the water')
    // Somebody saw them awake since: that counts before the other answer.
    expect(words(fToC(55), 120, 'worn', { ...out, state: 'calm' })).toBe('Up to 4 h left')
  })
  it('only an immersion suit makes the time longer than the table; a child, a swimmer or a rough sea bring the short end forward', () => {
    const at = (facts: Facts) => survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket: 'worn', facts })
    expect([at({ clothing: 'immersion_suit' }).survivalMin, at({ clothing: 'immersion_suit' }).survivalMax]).toEqual([180, 1080])
    for (const facts of [{ age: 8 }, { age: 70 }, { activity: 'swimming' }, { sea: 'rough' }, { build: 'small' }, { state: 'panicked' }, { clothing: 'none' }] as Facts[]) {
      expect(at(facts).survivalMin, JSON.stringify(facts)).toBeLessThan(60)
      expect(at(facts).survivalMax, JSON.stringify(facts)).toBe(360)
    }
    // What would add time adds none.
    expect([at({ clothing: 'heavy', build: 'large', activity: 'huddle' }).survivalMin, at({ sea: 'unknown' }).survivalMin]).toEqual([60, 60])
  })
  it('without the water or the time a danger somebody has told us about is still said, and nothing is made up', () => {
    const no = 'Unknown: no water temperature'
    expect(dangerWithoutTime('none', {}, no)).toBe('No life jacket: they can drown as soon as they tire. Unknown: no water temperature')
    expect(dangerWithoutTime('none', {}, 'Unknown: the time they went in is not entered', true)).toBe('No life jacket: in water this cold they can drown at any moment. Unknown: the time they went in is not entered')
    expect(dangerWithoutTime('none', { conscious: 'unconscious' }, no)).toBe('Can drown in minutes: search and resuscitate at once')
    expect(dangerWithoutTime('worn', { state: 'unconscious' }, no)).toBe('Can drown now unless something keeps their face out of the water. Unknown: no water temperature')
    for (const j of ['worn', 'unknown', 'type_i'] as const) expect(dangerWithoutTime(j, {}, no)).toBeNull()
  })
  it('never says there is no limit without what kills there, and never that a search is over', () => {
    expect(words(fToC(75), 240)).toBe('The table gives no end. Some die sooner')
    expect(words(fToC(82), 240)).toBe('The cold sets no limit. Drowning is the danger')
    for (const f of [30, 45, 55, 65, 75, 85]) {
      for (const min of [1, 60, 300, 3000, 30000]) {
        const e = survivalEstimate({ waterTempC: fToC(f), elapsedMinutes: min, jacket: 'none' })
        if (e.window === 'past') expect(timeLeftText(e, min) + e.phaseLabel).toMatch(/keep searching.*not the end of a search/)
      }
    }
  })
  it('70 to 80 °F is "3 hours or more": there is no long end to count to', () => {
    // The table reads "3 hours to indefinite". It used to be counted as 72 h.
    // And "at least 1 h more" was a promise the table does not make.
    expect(words(fToC(75), 120)).toBe('The table gives 3 h or more. Some die sooner')
    const r = survivalEstimate({ waterTempC: fToC(75), elapsedMinutes: 0, jacket: 'unknown' })
    expect(formatSurvivalRange(r.survivalMin, r.survivalMax)).toBe('3 h or more')
  })
  it('a temperature on a line of the table stays on its side of it', () => {
    for (const f of [40, 50, 60, 70, 80]) {
      const at = survivalEstimate({ waterTempC: fToC(f), elapsedMinutes: 0, jacket: 'unknown' })
      const under = survivalEstimate({ waterTempC: fToC(f - 1), elapsedMinutes: 0, jacket: 'unknown' })
      expect(at.survivalMax).toBe(under.survivalMax)
    }
  })
})

describe('the life jacket answer', () => {
  it.each([
    ['never asked: the column starts at false', { has_life_jacket: false }, 'unknown'],
    ['nothing at all', {}, 'unknown'],
    ['confirmed none', { has_life_jacket: false, life_jacket_type: 'none' }, 'none'],
    ['worn, type not said', { has_life_jacket: true }, 'worn'],
    ['worn, type two', { has_life_jacket: true, life_jacket_type: 'type_ii' }, 'type_ii'],
    ['a throwable is held, not worn', { has_life_jacket: true, life_jacket_type: 'type_iv' }, 'type_iv'],
    ['yes and none at once', { has_life_jacket: true, life_jacket_type: 'none' }, 'unknown'],
    ['no, with a type left over', { has_life_jacket: false, life_jacket_type: 'type_i' }, 'unknown'],
  ])('%s', (_what, row, code) => {
    expect(jacketOf(row)).toBe(code)
  })
  it('only a confirmed none changes the times', () => {
    const least = (jacket: JacketCode) => survivalEstimate({ waterTempC: 13, elapsedMinutes: 0, jacket }).survivalMin
    expect((['unknown', 'worn', 'type_i', 'type_iv', 'none'] as const).map(least)).toEqual([60, 60, 60, 60, 30])
  })
  it('an answer comes back as it was given', () => {
    for (const a of ['yes', 'no', 'unknown'] as const) expect(pfdOf(jacketOf(jacketColumns(a)))).toBe(a)
    // Asking again does not lose the type somebody entered.
    expect(jacketOf(jacketColumns('yes', { life_jacket_type: 'type_i' }))).toBe('type_i')
  })
})

describe('formatSurvivalMinutes', () => {
  it('renders minutes, hours and the unbounded case', () => {
    expect(formatSurvivalMinutes(45)).toBe('45 min')
    expect(formatSurvivalMinutes(150)).toBe('2 h 30 min')
    // It was rounded to "4 h", which is more than there is.
    expect(formatSurvivalMinutes(215)).toBe('3 h 35 min')
    expect(formatSurvivalMinutes(600)).toBe('10 h')
    expect(formatSurvivalMinutes(59.9)).toBe('1 h')
    expect(formatSurvivalMinutes(Number.POSITIVE_INFINITY)).toBe('not set by the cold')
  })
})

describe('the screen speaks Fahrenheit, the record stays Celsius', () => {
  it('converts both ways against known fixed points', () => {
    expect(cToF(0)).toBe(32)
    expect(cToF(100)).toBe(212)
    expect(cToF(-40)).toBe(-40)
    expect(fToC(32)).toBe(0)
    expect(fToC(212)).toBe(100)
    expect(fToC(-40)).toBe(-40)
  })

  it('round-trips a typed Fahrenheit value through the stored Celsius', () => {
    // What the Datum tab does: the crew types °F, `water_temp_c` is written in
    // Celsius, and the box is seeded back from that column next time.
    for (const typedF of [32, 55, 70, 84, 98]) {
      const stored = fToC(typedF)
      expect(Math.round(cToF(stored))).toBe(typedF)
    }
  })

  it('does not relabel a stored Celsius value as Fahrenheit', () => {
    // The dangerous direction, and the reason the read path converts at all.
    // 21 °C is shirtsleeves; 21 °F is a survival window measured in minutes,
    // and showing the raw stored number under an °F label says the second.
    const storedC = 21
    expect(Math.round(cToF(storedC))).toBe(70)

    const asIfMislabelled = survivalEstimate({
      waterTempC: fToC(21),
      elapsedMinutes: 0,
      jacket: 'unknown',
    })
    const correct = survivalEstimate({
      waterTempC: storedC,
      elapsedMinutes: 0,
      jacket: 'unknown',
    })
    // Not a cosmetic difference: one is a bounded window, the other is not.
    expect(asIfMislabelled.survivalMax).toBeLessThan(correct.survivalMax)
  })

  it('still reads the USCG table correctly when driven from Fahrenheit', () => {
    // 55 °F sits in the ≤60 row — the same row the Celsius test above asserts.
    const r = survivalEstimate({
      waterTempC: fToC(55),
      elapsedMinutes: 0,
      jacket: 'unknown',
    })
    expect(r.survivalMin).toBe(60)
    expect(r.survivalMax).toBe(360)
  })
})
