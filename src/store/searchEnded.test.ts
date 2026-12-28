import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ME, server } from '@/test/fakeServer'
import { SearchEnded } from '@/components/SearchEnded'
import { followSearch, needsPosition, signedOutHere } from '@/lib/autoTrack'
import type { Incident } from '@/lib/types'
import { useAlerts } from './useAlerts'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useNavigation } from './useNavigation'
import { useSearchPlan } from './useSearchPlan'
import { useTaskSteer } from './useTaskSteer'
import { useTeams } from './useTeams'
import { useToast } from './useToast'
import { useTracker } from './useTracker'
import { useWaypoints } from './useWaypoints'

/** A search ends under a crew: what they record next, and the position of the phone. */
const incident = (id: string, over: Partial<Incident> = {}) =>
  ({
    id, client_id: id, team_id: 'team', incident_number: `INC-${id}`, incident_type: 'other', status: 'active',
    created_by: 'other', created_at: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-01T10:00:00.000Z', ...over,
  }) as Incident

const store = () => useIncidents.getState()
const on = () => store().activeIncident('team')?.id ?? null
const watches = { on: 0, cleared: 0 }

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  Object.assign(watches, { on: 0, cleared: 0 })
  vi.stubGlobal('navigator', {
    onLine: true,
    geolocation: { watchPosition: () => ++watches.on, clearWatch: () => void watches.cleared++ },
  })
  server.reset()
  useAuth.setState({ user: { id: ME } as never })
  useTeams.setState({ activeTeamId: 'team', teams: [{ id: 'team', name: 'T' }] as never })
  useAlerts.setState({ list: [], known: {} })
  useWaypoints.setState({ cache: [], pending: [], failed: [], syncing: false, ownerId: ME })
  useIncidents.setState({ cache: [], pending: [], failed: [], syncing: false, ownerId: ME, currentIncidentId: null, lastSearchId: null })
  useTracker.getState().stop()
  useTracker.setState({ stoppedFor: null })
  useToast.getState().clear()
})
afterEach(() => useTracker.getState().stop())

const ends = async (row: Incident) => {
  server.answer = (a) => (a.table === 'incidents' && a.method === 'GET' ? { status: 200, body: [row] } : undefined)
  await store().refresh(row.id)
  server.answer = () => undefined
}
const closed = (id: string, over: Partial<Incident> = {}) =>
  incident(id, { status: 'closed', ended_at: '2026-12-01T14:05:00.000Z', updated_at: '2026-12-01T14:05:00.000Z', ...over })
const recorded = async () => (await useWaypoints.getState().create({ name: 'x', lat: 29, lon: -94 } as never))?.incident_id

describe('command ends the search this crew is on, and another one is open', () => {
  it.each([
    ['joined from the list', { currentIncidentId: 'a', lastSearchId: null }],
    ['their team\'s own', { currentIncidentId: null, lastSearchId: null }],
  ])('%s: they are on none until they choose', async (_, how) => {
    useIncidents.setState({ cache: [incident('b', { created_at: '2026-12-01T09:00:00.000Z' }), incident('a')].reverse(), ...how })
    store().noteOn(store().activeIncident('team'))
    expect(on()).toBe('a')
    await ends(closed('a'))
    expect(on()).toBeNull()
    expect(await recorded()).toBeNull()
    expect(store().searchEnded('team')).toMatchObject({ over: { id: 'a' }, others: [{ id: 'b' }] })
    store().goOnWith('b')
    expect(on()).toBe('b')
    expect(await recorded()).toBe('b')
    expect(store().searchEnded('team')).toBeNull()
  })

  it('and the Incident page says what ended and what they can go on with', () => {
    const html = renderToString(createElement(SearchEnded, { over: closed('a'), others: [incident('b')], onChoose: () => {} })).replace(/<!-- -->/g, '')
    expect(html).toMatch(/INC-a is over/)
    expect(html).toMatch(/Closed, .*You are not on a search now/)
    expect(html).toMatch(/Go on with INC-b/)
  })

  it('is remembered when the app is closed in between', () => {
    useIncidents.setState({ cache: [incident('a')] })
    store().noteOn(incident('a'))
    const kept = useIncidents.persist.getOptions().partialize!(store()) as { lastSearchId: string }
    expect(kept.lastSearchId).toBe('a')
  })

  it('a suspended search is not over: they stay on it', async () => {
    useIncidents.setState({ cache: [incident('a'), incident('b', { created_at: '2026-12-01T09:00:00.000Z' })] })
    store().noteOn(store().activeIncident('team'))
    await ends(incident('a', { status: 'suspended', updated_at: '2026-12-01T14:05:00.000Z' }))
    expect(on()).toBe('a')
    expect(store().searchEnded('team')).toBeNull()
  })

  it('a search the team opens afterwards is theirs without asking, as always', () => {
    useIncidents.setState({ cache: [incident('c', { created_at: '2026-12-02T08:00:00.000Z' }), closed('a'), incident('b')], lastSearchId: 'a' })
    expect(on()).toBe('c')
  })

  it('and when a teammate opens a newer one while theirs still runs, they are told', () => {
    useIncidents.setState({ cache: [incident('a')] })
    store().noteOn(store().activeIncident('team'))
    expect(useAlerts.getState().list).toEqual([])
    useIncidents.setState({ cache: [incident('b', { created_at: '2026-12-01T12:00:00.000Z' }), incident('a')] })
    store().noteOn(store().activeIncident('team'))
    expect(useAlerts.getState().list).toMatchObject([{ title: 'You are now on INC-b' }])
    // Chosen by the crew: no news.
    store().goOnWith('a')
    store().noteOn(store().activeIncident('team'))
    expect(useAlerts.getState().list).toHaveLength(1)
  })
})

describe('the track that started by itself', () => {
  const watching = () => useTracker.getState().watching

  it('stops when the search is over, and the crew is told', () => {
    followSearch('a', false)
    expect(watching()).toBe(true)
    followSearch(null, false)
    expect(watching()).toBe(false)
    expect(watches).toEqual({ on: 1, cleared: 1 })
    expect(useToast.getState().message).toMatch(/Tracking has stopped/)
  })

  it('goes on while something else needs the position, and stops after it', () => {
    followSearch('a', false)
    followSearch(null, true)
    expect(watching()).toBe(true)
    followSearch(null, false)
    expect(watching()).toBe(false)
  })

  it('goes on over a change of search', () => {
    followSearch('a', false)
    followSearch('b', false)
    expect(watching()).toBe(true)
    expect(watches.on).toBe(1)
    followSearch(null, false)
    expect(watching()).toBe(false)
  })

  it('is left alone when the crew started it', () => {
    useTracker.getState().start()
    followSearch('a', false)
    followSearch(null, false)
    expect(watching()).toBe(true)
  })

  it('and not started again after the crew stopped it', () => {
    followSearch('a', false)
    useTracker.getState().stopByCrew('a')
    followSearch('a', false)
    expect(watching()).toBe(false)
  })

  it('a passage, a pattern or a task of this search needs it; one of the ended search does not', () => {
    expect(needsPosition(null)).toBe(false)
    useNavigation.setState({ status: 'navigating' })
    expect(needsPosition(null)).toBe(true)
    useNavigation.setState({ status: 'idle' })
    useSearchPlan.setState({ run: { target: 0 } as never })
    expect(needsPosition(null)).toBe(true)
    useSearchPlan.setState({ run: null })
    useTaskSteer.setState({ run: { incidentId: 'a' } as never })
    expect(needsPosition('a')).toBe(true)
    expect(needsPosition(null)).toBe(false)
    useTaskSteer.setState({ run: null })
  })
})

it('signing out stops the position, also one the crew started, in the middle of a passage', () => {
  useTracker.getState().start()
  useNavigation.setState({ status: 'navigating' })
  signedOutHere()
  expect(useTracker.getState().watching).toBe(false)
  expect(watches.cleared).toBe(1)
  expect(useNavigation.getState().status).toBe('idle')
})
