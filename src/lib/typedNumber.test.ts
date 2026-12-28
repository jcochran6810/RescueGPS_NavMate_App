import { describe, expect, it } from 'vitest'
import { readNumber } from './typedNumber'
import { readVesselField } from './vessel'

describe('a number typed in a box', () => {
  it.each([
    ['12', 12], ['0.8', 0.8], ['0,8', 0.8], [' 8,5 ', 8.5], ['.5', 0.5], ['3.', 3], ['-2', -2], ['045', 45],
  ])('%j is %d', (typed, n) => expect(readNumber(typed)).toBe(n))
  it('an empty box is no answer, not 0', () => expect(readNumber('  ')).toBeNull())
  it.each(['8 to 10', '1e3', '0x10', '1,234.5', '1.2.3', '3.5 ft', 'x', '-'])('%j is not one', (typed) => expect(readNumber(typed)).toBeNaN())
  it("a boat's speed typed with a comma keeps its decimals", () => {
    expect(readVesselField('18,5', 'cruise_speed_kn')).toBe(18.5)
    expect(readVesselField('18 kn', 'cruise_speed_kn')).toBeNull()
  })
})
