import { describe, expect, it } from 'vitest'
import { SETTLE_MS, tapGuard } from './useSettled'

describe('a double tap', () => {
  it('answers once when the first tap changed what is under the thumb', () => {
    const g = tapGuard()
    expect(g.tap(100, 400, 1000)).toBe(true)
    expect(g.changed(1010)).toBe(false)
    expect(g.tap(103, 396, 1150)).toBe(false)
    // Once it has settled the same place is a press again.
    expect(g.tap(103, 396, 1010 + SETTLE_MS)).toBe(true)
  })

  it('a quick press on another button is an answer of its own', () => {
    const g = tapGuard()
    g.tap(100, 400, 1000)
    g.changed(1010)
    expect(g.tap(220, 400, 1150)).toBe(true)
  })

  it('where nothing changed, two taps are two taps: + on the chart, twice', () => {
    const g = tapGuard()
    g.tap(350, 90, 1000)
    expect(g.tap(350, 90, 1120)).toBe(true)
  })

  it('knows a change that came in from one a tap made', () => {
    const g = tapGuard()
    expect(g.changed(500)).toBe(true)
    g.tap(100, 400, 1000)
    expect(g.changed(1000 + SETTLE_MS)).toBe(false)
    expect(g.changed(9000)).toBe(true)
  })
})
