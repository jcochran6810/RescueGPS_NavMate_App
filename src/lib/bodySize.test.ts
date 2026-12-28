import { describe, expect, it } from 'vitest'
import { cmOf, inFeetAndPounds, kgOf } from './bodySize'
import { EMPTY_VICTIM, draftOf, victimChanges, victimRow, victimUpdatePatch } from './victim'

/** 5 ft 10 in is 70 in; 70 x 2.54 = 177.8 cm. 180 lb x 0.453592 = 81.6 kg. */
describe('height and weight, between the two apps', () => {
  it('converts, and there and back is the same', () => {
    expect(cmOf(5, 10)).toBe(178)
    expect(kgOf(180)).toBe(82)
    expect(inFeetAndPounds({ height_cm: 178, weight_kg: 82 })).toEqual({ height_ft: 5, height_in: 10, weight_lbs: 181 })
    for (let i = 24; i < 90; i++) {
      const cm = cmOf(Math.floor(i / 12), i % 12)
      const back = inFeetAndPounds({ height_cm: cm })
      expect(Number(back.height_ft) * 12 + Number(back.height_in)).toBe(i)
    }
  })

  it('nothing entered stays nothing', () => {
    expect(cmOf(null, null)).toBeNull()
    expect(cmOf(5, null)).toBe(152)
    expect(kgOf(null)).toBeNull()
    expect(draftOf({ height_cm: null, weight_kg: null })).toMatchObject({ height_ft: '', height_in: '', weight_lbs: '' })
  })

  it('a person command described shows their size here', () => {
    expect(draftOf({ name: 'A', height_cm: 178, weight_kg: 82 })).toMatchObject({ height_ft: '5', height_in: '10', weight_lbs: '181' })
  })

  it('and one a crew described reaches command, in its own columns', () => {
    const v = { ...EMPTY_VICTIM, height_ft: '5', height_in: '10', weight_lbs: '180' }
    expect(victimRow(v, 'inc')).toMatchObject({ height_ft: 5, height_in: 10, height_cm: 178, weight_lbs: 180, weight_kg: 82 })
    expect(victimUpdatePatch(v, 'inc')).toMatchObject({ height_cm: 178, weight_kg: 82 })
  })

  it('what this crew typed is shown as typed; what command changed since is shown changed', () => {
    const row = { height_ft: 5, height_in: 10, height_cm: 178, weight_lbs: 180, weight_kg: 82 }
    expect(draftOf(row)).toMatchObject({ height_ft: '5', height_in: '10', weight_lbs: '180' })
    expect(draftOf({ ...row, height_cm: 183, weight_kg: 100 })).toMatchObject({ height_ft: '6', height_in: '0', weight_lbs: '220' })
  })

  it('a correction goes out whole, and a save that changes nothing about it leaves it alone', () => {
    const before = draftOf({ height_cm: 178, weight_kg: 82 })
    expect(victimChanges(before, { ...before, height_in: '11' })).toEqual({ height_ft: 5, height_in: 11, height_cm: 180 })
    expect(victimChanges(before, { ...before, name: 'A' })).toEqual({ name: 'A' })
    expect(victimChanges(before, { ...before, height_ft: '', height_in: '' })).toEqual({ height_ft: null, height_in: null, height_cm: null })
  })
})
