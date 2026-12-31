import { describe, it, expect } from 'vitest'
import {
  EMPTY_VICTIM,
  victimIsEmpty,
  victimRow,
  victimUpdatePatch,
  victimSummary,
  GENDERS,
  BODY_TYPES,
  CLOTHING_TYPES,
  SWIMMING_ABILITY,
  INTOXICATION,
  VICTIM_STATUS,
  draftOf,
  foundOf,
  readFound,
  statusLabel,
  victimChanges,
  victimForHandoff,
  nothingKnown,
  VICTIM_COLUMNS,
} from './victim'
import { jacketColumns } from './survival'

describe('victimRow', () => {
  /*
   * Empty boxes must become SQL null, not empty strings. Two reasons, and the
   * second one is the dangerous one: their dashboard renders what is present
   * and `''` is present, and `''` satisfies none of the CHECK constraints on
   * gender, build, clothing weight, swimming ability or intoxication — so a
   * blank choice written as `''` is an insert the database refuses, which
   * stops the offline queue behind it.
   */
  it('writes an untouched form as nulls, not empty strings', () => {
    const row = victimRow(EMPTY_VICTIM, 'inc-1')
    for (const key of [
      'name', 'age', 'gender', 'height_ft', 'height_in', 'weight_lbs',
      'body_type', 'hair_color', 'upper_clothing', 'upper_clothing_color',
      'lower_clothing', 'lower_clothing_color', 'clothing_type',
      'life_jacket_color', 'swimming_ability', 'intoxication_level', 'injuries',
    ]) {
      expect(row[key], key).toBeNull()
    }
    expect(row.incident_id).toBe('inc-1')
    expect(row.status).toBe('missing')
    // Not "no": nobody has said. Written, because the column starts at false.
    expect(row.has_life_jacket).toBeNull()
    // A box that is not ticked says nothing either.
    expect(row.life_jacket_has_reflective).toBeNull()
  })

  it('never invents a number from an empty or unreadable box', () => {
    // Number('') is 0 and Number('abc') is NaN — the same class of bug as the
    // import that turned a missing coordinate into a position off Africa.
    const row = victimRow({ ...EMPTY_VICTIM, age: '   ', weight_lbs: 'heavy' }, 'i')
    expect(row.age).toBeNull()
    expect(row.weight_lbs).toBeNull()
  })

  it('keeps feet, inches and pounds as the table’s own columns', () => {
    const row = victimRow(
      { ...EMPTY_VICTIM, height_ft: '5', height_in: '10', weight_lbs: '185' },
      'i',
    )
    expect(row.height_ft).toBe(5)
    expect(row.height_in).toBe(10)
    expect(row.weight_lbs).toBe(185)
  })

  it('carries every choice as a value the live CHECK constraints allow', () => {
    for (const [field, options] of [
      ['gender', GENDERS],
      ['body_type', BODY_TYPES],
      ['clothing_type', CLOTHING_TYPES],
      ['swimming_ability', SWIMMING_ABILITY],
      ['intoxication_level', INTOXICATION],
      ['status', VICTIM_STATUS],
    ] as const) {
      for (const option of options) {
        const row = victimRow({ ...EMPTY_VICTIM, [field]: option.value }, 'i')
        // Either the value itself, or null for "not recorded" — never ''.
        expect(row[field] === null || row[field] === option.value, `${field}=${option.value}`).toBe(true)
        expect(row[field]).not.toBe('')
      }
    }
  })
})

describe('victimIsEmpty', () => {
  it('is true for a form nobody has touched', () => {
    expect(victimIsEmpty(EMPTY_VICTIM)).toBe(true)
  })

  it('is false the moment anything at all is said', () => {
    expect(victimIsEmpty({ ...EMPTY_VICTIM, upper_clothing_color: 'red' })).toBe(false)
    expect(victimIsEmpty({ ...EMPTY_VICTIM, has_life_jacket: true })).toBe(false)
  })

  /* Status defaults to "missing" on a blank form, so it cannot count. */
  it('does not count the status that was never chosen', () => {
    expect(victimIsEmpty({ ...EMPTY_VICTIM, status: 'missing' })).toBe(true)
  })
})

describe('victimSummary', () => {
  it('reads like a radio call, clothing first', () => {
    const line = victimSummary({
      ...EMPTY_VICTIM,
      name: 'J. Doe',
      age: '34',
      gender: 'male',
      height_ft: '5',
      height_in: '10',
      upper_clothing_color: 'red',
      upper_clothing: 't-shirt',
      lower_clothing_color: 'blue',
      lower_clothing: 'jeans',
      has_life_jacket: true,
    })
    expect(line).toContain('J. Doe')
    expect(line).toContain("5'10\"")
    expect(line).toContain('red t-shirt')
    expect(line).toContain('blue jeans')
    expect(line).toContain('life jacket ON')
  })

  /*
   * "Nobody has said" is itself worth seeing: a search run assuming a life
   * jacket that was never reported is a search run on a survival window that
   * does not exist.
   */
  it('tells nobody has said about a life jacket from a confirmed no', () => {
    expect(victimSummary(EMPTY_VICTIM)).toContain('life jacket not known')
    expect(victimSummary({ ...EMPTY_VICTIM, life_jacket_type: 'none' })).toContain('NO life jacket')
  })
})

describe('victimUpdatePatch (the row is shared with the command wizard)', () => {
  it('sends only what the crew has: an empty box never blanks what command entered', () => {
    // The crew typed clothing offline; meanwhile the IC wrote the name, age
    // and build on the dashboard. The crew's save must not null those out.
    const patch = victimUpdatePatch(
      { ...EMPTY_VICTIM, upper_clothing: 'jacket', upper_clothing_color: 'red' },
      'inc-1',
    )
    expect(patch).toEqual({ upper_clothing: 'jacket', upper_clothing_color: 'red' })
    expect('name' in patch).toBe(false)
    expect('status' in patch).toBe(false)
    expect('has_life_jacket' in patch).toBe(false)
  })

  it('still corrects: a filled box, a yes, and a status the crew set all go', () => {
    const patch = victimUpdatePatch(
      { ...EMPTY_VICTIM, name: 'J. Doe', has_life_jacket: true, status: 'located' },
      'inc-1',
    )
    expect(patch).toMatchObject({ name: 'J. Doe', has_life_jacket: true, status: 'located' })
  })

  it('sends an "estimated" flag only with the number it qualifies', () => {
    expect('height_estimated' in victimUpdatePatch({ ...EMPTY_VICTIM, height_estimated: true }, 'i')).toBe(false)
    expect(victimUpdatePatch({ ...EMPTY_VICTIM, height_ft: '5', height_estimated: false }, 'i')).toMatchObject({
      height_ft: 5,
      height_estimated: false,
    })
    expect(victimUpdatePatch({ ...EMPTY_VICTIM, weight_lbs: '180', weight_estimated: true }, 'i')).toMatchObject({
      weight_lbs: 180,
      weight_estimated: true,
    })
  })

  it('a life jacket: "not known" takes nothing away, a confirmed "no" goes as the two columns together', () => {
    const said = (answer: 'yes' | 'no' | 'unknown') => ({ ...EMPTY_VICTIM, name: 'J. Doe', ...jacketColumns(answer) })
    expect(victimUpdatePatch(said('unknown'), 'i')).toEqual({ name: 'J. Doe' })
    expect(victimUpdatePatch(said('no'), 'i')).toEqual({ name: 'J. Doe', has_life_jacket: false, life_jacket_type: 'none' })
    // The crew takes back a "yes" command has: that is a change.
    expect(victimChanges(said('yes'), said('unknown'))).toEqual({ has_life_jacket: null })
    // A row nobody was asked about, opened and saved, is left as it is.
    const row = { has_life_jacket: false, life_jacket_type: null, name: 'J. Doe' }
    expect(victimChanges(draftOf(row), { ...draftOf(row), age: '34' })).toEqual({ age: 34 })
  })

  it('an untouched form changes nothing', () => {
    expect(victimUpdatePatch(EMPTY_VICTIM, 'inc-1')).toEqual({})
  })
})

describe('awake or unconscious', () => {
  it('is asked for, handed on, and counts as something known', () => {
    // The survival time turns on it: unconscious without a life jacket is drowning in minutes.
    expect(VICTIM_COLUMNS).toContain('consciousness')
    expect(victimForHandoff({ consciousness: 'unconscious' }, 'inc').consciousness).toBe('unconscious')
    expect(nothingKnown({ consciousness: 'unconscious' })).toBe(false)
    // The answer "not known" is not something known.
    expect(nothingKnown({ consciousness: 'unknown', sea_state: 'unknown' })).toBe(true)
  })
})

describe('a person found', () => {
  const NOW = new Date(2026, 11, 28, 14, 0).getTime()
  const HERE = { lat: 29.3127, lon: -94.7852 }

  it('writes when and where, both or the place not known', () => {
    const at = new Date(2026, 11, 28, 13, 45).toISOString()
    expect(readFound({ status: 'rescued', at: '2026-12-28T13:45', where: HERE }, NOW)).toEqual({
      patch: { status: 'rescued', located_at: at, located_lat: 29.3127, located_lng: -94.7852 },
    })
    // Not known is null, never 0.
    expect(readFound({ status: 'recovered', at: '2026-12-28T13:45', where: null }, NOW)).toEqual({
      patch: { status: 'recovered', located_at: at, located_lat: null, located_lng: null },
    })
  })

  it('taking it back clears all three', () => {
    expect(readFound({ status: 'missing', at: '', where: HERE }, NOW)).toEqual({
      patch: { status: 'missing', located_at: null, located_lat: null, located_lng: null },
    })
  })

  it('says what is missing and never guesses it', () => {
    const problem = (over: object) => (readFound({ status: 'rescued', at: '2026-12-28T13:45', where: HERE, ...over }, NOW) as { problem: string }).problem
    expect(problem({ status: '' })).toBe('Choose what happened.')
    expect(problem({ at: '' })).toBe('Type the time.')
    expect(problem({ at: '2026-12-28T14:02' })).toBe('That time is in the future.')
    expect(problem({ where: { lat: 29.3, lon: NaN } })).toMatch(/Type the position/)
  })

  it('reads it back, also a row that has the status only', () => {
    expect(foundOf({ status: 'missing', located_at: 'x' })).toBeNull()
    expect(foundOf({ status: 'rescued', located_at: null, located_lat: null, located_lng: null })).toEqual({ at: null, position: null })
    // The database sends these numbers as text or as numbers.
    expect(foundOf({ status: 'located', located_at: 'T', located_lat: '29.3127000', located_lng: -94.7852 })).toEqual({ at: 'T', position: HERE })
    expect(statusLabel('located')).toBe('Seen, not picked up yet')
    expect(statusLabel(null)).toBe('Missing')
  })
})
