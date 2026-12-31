import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * A phone kept awake on the chart loses its signal for ten minutes. What
 * teammates logged meanwhile is never replayed by the live link, so it is read
 * again: when the link is back, when the signal is back, when the phone is
 * taken out of a pocket, and every few minutes for a link that stays down.
 */
vi.hoisted(() => {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
})
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { server } from '@/test/fakeServer'
import { supabase } from '@/lib/supabase'
import { RECORDS_REFRESH_MS, subscribeIncidentRecords } from '@/lib/liveRecords'

let status: (s: string) => void = () => {}
const channel = {
  on: () => channel,
  subscribe: (cb?: (s: string) => void) => {
    status = cb ?? (() => {})
    return channel
  },
}
Object.assign(supabase, { channel: () => channel, removeChannel: async () => 'ok' })

/** The people take two reads: who they are, and command's notes about them. */
const read = () => [...new Set(server.asked.filter((a) => a.method === 'GET').map((a) => a.table))].sort()
const settle = () => vi.advanceTimersByTimeAsync(50)

let win: EventTarget
let doc: EventTarget & { visibilityState: string }
beforeEach(async () => {
  vi.useFakeTimers()
  win = new EventTarget()
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  server.reset()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('teammates\' waypoints, clues and people after a gap in the signal', () => {
  it('are read again when the live link is (back) up', async () => {
    const off = subscribeIncidentRecords('inc-1')
    await settle()
    server.reset()
    status('SUBSCRIBED')
    await settle()
    expect(read()).toEqual(['environmental_data', 'incident_shared_state', 'sar_records', 'timeline_events', 'victims', 'waypoints'])
    server.reset()
    status('CHANNEL_ERROR')
    await settle()
    expect(read()).toEqual([])
    status('SUBSCRIBED')
    await settle()
    expect(read()).toEqual(['environmental_data', 'incident_shared_state', 'sar_records', 'timeline_events', 'victims', 'waypoints'])
    off()
  })

  it("command's weather and drift run are read at once: the survival clock needs its water temperature", async () => {
    const off = subscribeIncidentRecords('inc-1')
    await settle()
    expect(read()).toEqual(['environmental_data', 'incident_shared_state'])
    off()
  })

  it.each([
    ['the signal is back', () => win.dispatchEvent(new Event('online'))],
    ['the app comes to the front', () => doc.dispatchEvent(new Event('visibilitychange'))],
  ])('are read again when %s, though the link never came up', async (_, happens) => {
    const off = subscribeIncidentRecords('inc-1')
    happens()
    await settle()
    expect(read()).toEqual(['environmental_data', 'incident_shared_state', 'sar_records', 'timeline_events', 'victims', 'waypoints'])
    off()
    server.reset()
    happens()
    await settle()
    expect(read()).toEqual([])
  })

  it('are read again every few minutes while the link stays down, until the search is left', async () => {
    const off = subscribeIncidentRecords('inc-1')
    await vi.advanceTimersByTimeAsync(RECORDS_REFRESH_MS + 50)
    expect(read()).toEqual(['environmental_data', 'incident_shared_state', 'sar_records', 'timeline_events', 'victims', 'waypoints'])
    off()
    server.reset()
    await vi.advanceTimersByTimeAsync(3 * RECORDS_REFRESH_MS)
    expect(read()).toEqual([])
  })
})
