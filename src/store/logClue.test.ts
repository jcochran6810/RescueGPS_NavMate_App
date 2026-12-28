import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import type { CluePayload, Fix } from '@/lib/types'
import { logClue, placeClue } from './logClue'
import { useAuth } from './useAuth'
import { useSarRecords } from './useSarRecords'
import { useToast } from './useToast'
import { useTracker } from './useTracker'

/**
 * A clue is only of use to command with a position: it is drawn on the map and
 * drifted back from there. One logged with no GPS, or seen ashore, got none and
 * could never be given one.
 */
const FIX = { lat: 29.3, lon: -94.8, accuracy: 6, timestamp: Date.parse('2026-12-01T10:00:00Z') } as Fix
const gps = (once: () => Promise<Fix | null>) => useTracker.setState({ once } as never)
const base = { type: 'debris' as const, note: '', photo: null, place: null, teamId: null, incidentId: 'inc' }
const clue = () => useSarRecords.getState().visible()[0]
const payload = () => clue().payload as CluePayload
const said = () => [useToast.getState().tone, useToast.getState().message]

beforeEach(() => {
  vi.useRealTimers()
  server.reset()
  vi.stubGlobal('navigator', { onLine: true })
  useAuth.setState({ user: { id: ME } as never })
  useSarRecords.getState().clearLocal()
  useToast.setState({ message: '' })
})

describe('a clue at the boat', () => {
  it('has the position the phone measured, and says it was measured', async () => {
    gps(async () => FIX)
    expect(await logClue({ ...base, note: 'white cooler' })).toMatchObject({ placed: true })
    expect(clue()).toMatchObject({ lat: 29.3, lon: -94.8, note: 'white cooler', recorded_at: '2026-12-01T10:00:00.000Z' })
    expect(payload()).toEqual({ clue_type: 'debris', description: 'white cooler', position_source: 'gps', accuracy_m: 6 })
    expect(said()[0]).toBe('success')
  })
})

describe('no GPS', () => {
  it('is saved, is not reported as done, and asks for the position', async () => {
    gps(async () => null)
    const { id, placed } = await logClue(base)
    expect(placed).toBe(false)
    expect(id).toBe(clue().id)
    expect(clue()).toMatchObject({ lat: null, lon: null })
    expect(said()).toEqual(['warn', 'Clue saved without a position: there is no GPS. Say where it was found'])
    expect(server.sent('sar_records')).toHaveLength(1)
  })

  it('does not wait for a cold receiver, and takes the position when it comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let found!: (f: Fix) => void
    gps(() => new Promise((r) => (found = r)))
    const done = logClue(base)
    await vi.advanceTimersByTimeAsync(3_100)
    expect(clue()).toMatchObject({ lat: null })
    expect(said()[0]).toBe('warn')
    found(FIX)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await done).toMatchObject({ placed: true })
    expect(clue()).toMatchObject({ lat: 29.3, lon: -94.8 })
    expect(payload().position_source).toBe('gps')
  })

  it('a late GPS position does not replace the one the crew gave meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let found!: (f: Fix) => void
    gps(() => new Promise((r) => (found = r)))
    const done = logClue(base)
    await vi.advanceTimersByTimeAsync(3_100)
    void placeClue(clue().id, { lat: 29.5, lon: -94.9, source: 'map', accuracy_m: null })
    await vi.advanceTimersByTimeAsync(3_000)
    found(FIX)
    await vi.advanceTimersByTimeAsync(3_000)
    await done
    expect(clue()).toMatchObject({ lat: 29.5, lon: -94.9 })
  })
})

describe('a position from the map or typed in', () => {
  it('goes to command as an estimate, never as a GPS fix', async () => {
    gps(async () => FIX)
    await logClue({ ...base, note: 'jacket on the rocks', place: { lat: 29.5, lon: -94.9, source: 'map', accuracy_m: null } })
    expect(clue()).toMatchObject({ lat: 29.5, lon: -94.9, note: 'jacket on the rocks' })
    // What command's evidence list shows.
    expect(payload()).toEqual({
      clue_type: 'debris',
      description: 'jacket on the rocks. Position is an estimate, chosen on the map',
      position_source: 'map',
    })
  })

  it('can be put on a clue that has none; the photo and the time stay', async () => {
    gps(async () => null)
    await logClue(base)
    const { id, recorded_at } = clue()
    await useSarRecords.getState().updateRecord(id, { payload: { ...payload(), photo_path: 'me/x/y.jpg' } })
    await placeClue(id, { lat: 29.5, lon: -94.9, source: 'typed', accuracy_m: null })
    expect(clue()).toMatchObject({ lat: 29.5, lon: -94.9, recorded_at })
    expect(payload()).toEqual({
      clue_type: 'debris', description: 'Debris. Position is an estimate, typed in', photo_path: 'me/x/y.jpg', position_source: 'typed',
    })
    expect(server.sent('sar_records', 'PATCH').at(-1)).toMatchObject({ lat: 29.5, lon: -94.9 })
    // Measured after all: nothing is left of the estimate.
    await placeClue(id, { lat: 29.51, lon: -94.91, source: 'gps', accuracy_m: 4 })
    expect(payload()).toEqual({ clue_type: 'debris', photo_path: 'me/x/y.jpg', position_source: 'gps', accuracy_m: 4 })
  })
})
