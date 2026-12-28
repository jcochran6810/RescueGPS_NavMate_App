import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
vi.mock('zustand', async (original) => {
  const real = await original<typeof import('zustand')>()
  const { useSyncExternalStore } = await import('react')
  // The server renderer reads a store's first state; here it reads the one now.
  const live = (api: { subscribe: never; getState: () => unknown }) =>
    Object.assign((pick: (s: unknown) => unknown = (s) => s) => useSyncExternalStore(api.subscribe, () => pick(api.getState()), () => pick(api.getState())), api)
  const make = (init: unknown) => live(real.createStore(init as never) as never)
  return { ...real, create: (init?: unknown) => (init ? make(init) : make) }
})
vi.mock('@/hooks/useUnsent', async () => ({ useUnsent: (await import('@/lib/unsent')).unsent }))

import { ME, server } from '@/test/fakeServer'
import { OwnUnitCard } from '@/components/OwnUnitCard'
import { unsent } from '@/lib/unsent'
import { useAlerts } from './useAlerts'
import { useIncidents } from './useIncidents'
import { useIncidentShare } from './useIncidentShare'
import { useOwnUnit, type OwnUnit } from './useOwnUnit'

/** The database's clock: every change is later than the one before. */
let tick = Date.parse('2026-12-01T10:00:00Z')
const later = () => new Date((tick += 1000)).toISOString()
const row = (over: object = {}) => ({
  id: 'u1', incident_id: 'inc', name: 'Rescue 1', unit_id: 'R1', resource_type: 'boat', status: 'onscene',
  current_lat: 29, updated_at: '2026-12-01T10:00:00Z', ...over,
})
const incident = { id: 'inc', client_id: 'inc', incident_number: 'INC-1', team_id: null, status: 'active', created_by: ME, created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z' }
const card = () => renderToString(createElement(OwnUnitCard)).replace(/<!-- -->/g, '')
let inDatabase = row()

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  inDatabase = row({ updated_at: later() })
  server.reset()
  server.answer = (a) => {
    if (a.table !== 'resources') return undefined
    if (a.method === 'PATCH') inDatabase = { ...inDatabase, ...(a.body as object), updated_at: later() }
    return { status: 200, body: [inDatabase] }
  }
  useAlerts.setState({ list: [], known: {}, muted: true })
  useIncidents.setState({ cache: [incident] as never, pending: [], failed: [], ownerId: ME, currentIncidentId: 'inc' })
  useIncidentShare.setState({ unitIds: { inc: 'u1' }, unitOwner: ME })
  useOwnUnit.setState({ units: {}, pending: [], failed: [], ownerId: null, syncing: false })
})

describe("this crew's unit at command", () => {
  it('shows the status command gave it, and tells the crew when it changes', async () => {
    await useOwnUnit.getState().load('inc', 'u1')
    expect(card()).toMatch(/command has it as.*On scene/)
    expect(useAlerts.getState().list).toHaveLength(0)
    inDatabase = { ...inDatabase, status: 'rtb', updated_at: later() }
    await useOwnUnit.getState().load('inc', 'u1')
    expect(useAlerts.getState().list.map((a) => [a.title, a.urgent])).toEqual([['Your unit is now: Returning', true]])
    expect(card()).toMatch(/aria-pressed="true"[^>]*>Returning/)
  })

  it('the crew says it is returning: kept out of signal, sent after, and not told back to them', async () => {
    await useOwnUnit.getState().load('inc', 'u1')
    vi.stubGlobal('navigator', { onLine: false })
    await useOwnUnit.getState().say(useOwnUnit.getState().mine('inc')!, { status: 'rtb' })
    expect(useOwnUnit.getState().mine('inc')?.status).toBe('rtb')
    expect(unsent().waiting['unit updates']).toBe(1)
    vi.stubGlobal('navigator', { onLine: true })
    await useOwnUnit.getState().flush()
    expect(server.sent('resources', 'PATCH')).toEqual([{ status: 'rtb' }])
    expect(useOwnUnit.getState().pending).toEqual([])
    expect(useOwnUnit.getState().units.inc.status).toBe('rtb')
    await useOwnUnit.getState().load('inc', 'u1')
    expect(useAlerts.getState().list).toHaveLength(0)
  })

  it('a change the database makes nothing of is not called sent', async () => {
    await useOwnUnit.getState().load('inc', 'u1')
    server.answer = (a) => (a.table === 'resources' ? { status: 200, body: [] } : undefined)
    await useOwnUnit.getState().say(useOwnUnit.getState().mine('inc')!, { resource_type: 'helicopter' })
    expect(unsent().refused.find((g) => g.kind === 'unit updates')?.items[0].what).toBe('Your unit: Helicopter')
  })

  it('hours out only where this database takes them', async () => {
    await useOwnUnit.getState().load('inc', 'u1')
    expect(card()).toContain('cannot be sent from here yet')
    inDatabase = row({ endurance_hrs: 6.5, updated_at: later() }) as never
    await useOwnUnit.getState().load('inc', 'u1')
    expect(card()).toMatch(/Hours you can stay out.*value="6.5"/)
  })

  it('never shows another person the unit of whoever had the phone before', async () => {
    useOwnUnit.setState({ units: { inc: row() as OwnUnit } })
    useIncidentShare.setState({ unitIds: {} })
    expect(card()).toBe('')
  })
})

describe('the battery', () => {
  const send = async (nav: object) => {
    vi.resetModules()
    vi.stubGlobal('navigator', { onLine: true, ...nav })
    return (await import('@/lib/battery')).batteryPct()
  }
  const battery = (over: object) => ({ getBattery: async () => ({ level: 1, charging: false, chargingTime: Infinity, dischargingTime: 3600, ...over }) })
  it('goes with the position when the phone tells, and is left out when it does not', async () => {
    expect(await send(battery({ level: 0.174 }))).toBe(17)
    expect(await send(battery({ level: 0 }))).toBe(0)
    expect(await send(battery({ level: 1 }))).toBe(100)
    // What a browser answers that cannot tell.
    expect(await send(battery({ charging: true, chargingTime: 0, dischargingTime: Infinity }))).toBeNull()
    expect(await send({})).toBeNull()
    expect(await send({ getBattery: async () => { throw new Error('no') } })).toBeNull()
  })

  it('is a column of the position command gets', async () => {
    vi.resetModules()
    vi.stubGlobal('navigator', { onLine: true, ...battery({ level: 0.17 }) })
    const share = (await import('./useIncidentShare')).useIncidentShare
    const fix = { lat: 29, lon: -94, accuracy: 5, heading: null, speed: null, altitude: null, timestamp: Date.now(), estimate: null }
    await share.getState().publish(fix as never, 'inc')
    expect((server.sent('asset_tracks') as { battery_pct?: number }[][]).flat().map((r) => r.battery_pct)).toEqual([17])
  })
})
