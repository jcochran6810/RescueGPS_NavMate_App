import { beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * A long shift fills the phone's storage. Nothing that is recorded may be lost
 * without a word, and nothing may stop being sent.
 */
const { mem, limit } = vi.hoisted(() => {
  const mem = new Map<string, string>()
  const limit = { chars: Infinity }
  const size = () => [...mem].reduce((n, [k, v]) => n + k.length + v.length, 0)
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const was = mem.get(k)
      if (size() - (was === undefined ? 0 : k.length + was.length) + k.length + v.length > limit.chars)
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      mem.set(k, v)
    },
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size
    },
  }
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
  return { mem, limit }
})
// The server render of a hook reads the state a store began with.
vi.mock('zustand', async (orig) => {
  const real = await orig<typeof import('zustand')>()
  const { createStore } = await import('zustand/vanilla')
  const make = (init: never) => {
    const api = createStore(init)
    return Object.assign((sel: (s: unknown) => unknown = (x) => x) => sel(api.getState()), api)
  }
  return { ...real, create: (init?: never) => (init ? make(init) : make) }
})
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ME, server } from '@/test/fakeServer'
import { StorageBanner } from '@/components/StorageBanner'
import { usePhoneStorage } from '@/lib/phoneStorage'
import { flushAll } from '@/lib/syncAll'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useMessages } from '@/store/useMessages'
import { useSarRecords } from '@/store/useSarRecords'
import { useWaypoints } from '@/store/useWaypoints'

const size = () => [...mem].reduce((n, [k, v]) => n + k.length + v.length, 0)
const onPhone = (key: string) => JSON.parse(mem.get(key) ?? '{}').state ?? {}
const online = (on: boolean) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: on }, configurable: true })
const input = (name: string) => ({ name, lat: 29, lon: -94, note: 'x'.repeat(300) })
const level = () => usePhoneStorage.getState().level

beforeEach(() => {
  limit.chars = Infinity
  mem.clear()
  server.reset()
  online(false)
  useAuth.setState({ user: { id: ME } as never })
  useIncidents.getState().clearLocal()
  useMessages.getState().clearLocal()
  useSarRecords.getState().clearLocal()
  useWaypoints.getState().clearLocal()
})

describe('the phone is full', () => {
  it('what is recorded stays, the crew is told, and it is still sent', async () => {
    mem.set('something else', 'x'.repeat(20_000))
    limit.chars = size() + 50
    const w = await useWaypoints.getState().create(input('A') as never)
    const r = await useSarRecords.getState().createRecord({ kind: 'clue', lat: 29, lon: -94, payload: {}, note: 'y'.repeat(300) } as never)
    expect(w?.name).toBe('A')
    expect(r?.kind).toBe('clue')
    expect(level()).toBe('full')
    online(true)
    await flushAll()
    expect(server.sent('waypoints')).toHaveLength(1)
    expect(server.sent('sar_records')).toHaveLength(1)
    expect(useWaypoints.getState()).toMatchObject({ pending: [], syncing: false })
    expect(useSarRecords.getState()).toMatchObject({ pending: [], syncing: false })
  })

  it('it is written as soon as there is room again', async () => {
    mem.set('something else', 'x'.repeat(20_000))
    limit.chars = size() + 50
    await useWaypoints.getState().create(input('A') as never)
    expect(level()).toBe('full')
    mem.delete('something else')
    await flushAll()
    expect(onPhone('navmate.waypoints.v2').pending).toHaveLength(1)
    expect(level()).toBe('ok')
  })
})

describe('making room', () => {
  it('takes the tide stations and what command sent for ended searches, not the search the crew is on', async () => {
    const chat = (id: string) => ({ [id]: [{ id: `m-${id}`, incident_id: id, body: 'x'.repeat(3_000) }] })
    useIncidents.setState({
      ownerId: ME, currentIncidentId: 'now',
      cache: [{ id: 'now', status: 'active', created_at: '' }, { id: 'old', status: 'closed', created_at: '' }] as never,
    })
    useMessages.setState({ ownerId: ME, byIncident: { ...chat('old'), ...chat('now') } as never })
    mem.set('navmate-tides', 'x'.repeat(3_000))
    limit.chars = size() + 50
    await useWaypoints.getState().create(input('A') as never)
    expect(onPhone('navmate.waypoints.v2').pending).toHaveLength(1)
    expect(mem.has('navmate-tides')).toBe(false)
    expect(Object.keys(onPhone('navmate.messages.v1').byIncident)).toEqual(['now'])
    expect(level()).toBe('ok')
  })

  it('unsent work comes before the copy of the server\'s list', async () => {
    useWaypoints.setState({
      ownerId: ME,
      cache: Array.from({ length: 30 }, (_, i) => ({ id: `w${i}`, name: 'x'.repeat(200), created_at: '' })) as never,
    })
    limit.chars = size() + 50
    await useWaypoints.getState().create(input('A') as never)
    expect(onPhone('navmate.waypoints.v2').pending).toHaveLength(1)
    // On screen nothing is missing, and the crew is not told that work would be lost.
    expect(useWaypoints.getState().visible()).toHaveLength(31)
    expect(level()).toBe('tight')
  })
})

it('the banner says what is at stake, and nothing while all is well', () => {
  const says = (l: 'ok' | 'tight' | 'full') => {
    usePhoneStorage.setState({ level: l })
    return renderToString(createElement(StorageBanner))
  }
  expect(says('ok')).toBe('')
  expect(says('tight')).toMatch(/still kept/)
  expect(says('full')).toMatch(/Do not close the app/)
  usePhoneStorage.setState({ level: 'ok' })
})
