import { beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * A photo taken out of signal waits on the phone for its waypoint. That the
 * waypoint is not in the list right now is no reason to throw the photo away:
 * the list may just not have been read yet (another crew member had the phone,
 * and the first read after signing in again failed).
 */
vi.hoisted(() => {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
})
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import { listStashed, removeStashed } from '@/lib/photoStash'
import { useWaypoints } from './useWaypoints'
import type { Waypoint } from '@/lib/types'

const photo = () => new File(['x'], 'p.jpg', { type: 'image/jpeg' })
const waypoint = (id: string): Waypoint => ({
  id, user_id: ME, team_id: null, name: 'W', lat: 29, lon: -94, note: '', photos: [],
  created_at: '2026-08-01T10:00:00Z', updated_at: '2026-08-01T10:00:00Z',
}) as Waypoint
const waiting = async () => (await listStashed('waypoint')).map((p) => p.targetId)

beforeEach(async () => {
  vi.useRealTimers()
  server.reset()
  await removeStashed((await listStashed()).map((p) => p.id))
  useWaypoints.getState().clearLocal()
  useWaypoints.setState({ ownerId: ME })
})

describe('photos waiting for their waypoint', () => {
  it('stay when the waypoints could not be read, and go up once they are', async () => {
    await useWaypoints.getState().stagePhotos('w1', [photo()])
    server.answer = (a) => (a.table === 'waypoints' && a.method === 'GET' ? { status: 500, body: 'down' } : undefined)
    await useWaypoints.getState().load()
    await useWaypoints.getState().drainStagedPhotos()
    expect(await waiting()).toEqual(['w1'])
    server.answer = (a) => (a.table === 'waypoints' && a.method === 'GET' ? { status: 200, body: [waypoint('w1')] } : undefined)
    await useWaypoints.getState().load()
    expect(await useWaypoints.getState().drainStagedPhotos()).toBe(1)
    expect(await waiting()).toEqual([])
  })

  it('go at once when this phone deleted the waypoint, but not before the server has agreed', async () => {
    useWaypoints.setState({ cache: [waypoint('w2')] })
    await useWaypoints.getState().stagePhotos('w2', [photo()])
    server.answer = (a) => (a.method === 'PATCH' ? { status: 503, body: 'down' } : undefined)
    await useWaypoints.getState().remove('w2')
    await useWaypoints.getState().drainStagedPhotos()
    expect(await waiting()).toEqual(['w2'])
    server.answer = () => undefined
    await useWaypoints.getState().flush()
    await useWaypoints.getState().drainStagedPhotos()
    expect(await waiting()).toEqual([])
  })

  it('go at once when a teammate deleted it, and after a week for one that never came', async () => {
    useWaypoints.setState({ cache: [waypoint('w3')] })
    await useWaypoints.getState().stagePhotos('w3', [photo()])
    await useWaypoints.getState().stagePhotos('w4', [photo()])
    useWaypoints.getState().applyRemote({ ...waypoint('w3'), deleted_at: '2026-08-01T11:00:00Z' } as Waypoint)
    await useWaypoints.getState().drainStagedPhotos()
    expect(await waiting()).toEqual(['w4'])
    vi.useFakeTimers({ now: Date.now() + 7 * 86_400_000 + 1000, toFake: ['Date'] })
    await useWaypoints.getState().drainStagedPhotos()
    expect(await waiting()).toEqual([])
  })
})
