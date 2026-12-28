import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The battery goes with a position. Whatever the phone does, the position goes. */
const phone = (getBattery?: () => Promise<unknown>) => vi.stubGlobal('navigator', { getBattery })
let read: () => Promise<number | null>

beforeEach(async () => {
  vi.resetModules()
  read = (await import('./battery')).batteryPct
})
afterEach(() => vi.useRealTimers())

describe('the battery that goes with a position', () => {
  it('a phone that never answers does not hold the position back', async () => {
    vi.useFakeTimers()
    phone(() => new Promise(() => {}))
    let answer: number | null | undefined
    void read().then((n) => (answer = n))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(answer).toBeNull()
  })

  it('a late answer is used the next time', async () => {
    vi.useFakeTimers()
    phone(() => new Promise((r) => setTimeout(r, 3_000, { level: 0.42, charging: false, chargingTime: Infinity, dischargingTime: 900 })))
    const first = read()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await first).toBeNull()
    expect(await read()).toBe(42)
  })

  it.each([
    ['cannot be asked', undefined],
    ['fails', async () => { throw new Error('no') }],
    ['says full and charging, as a browser does that cannot tell', async () => ({ level: 1, charging: true, chargingTime: 0, dischargingTime: Infinity })],
  ])('is not known when the phone %s', async (_, getBattery) => {
    phone(getBattery)
    expect(await read()).toBeNull()
  })
})
