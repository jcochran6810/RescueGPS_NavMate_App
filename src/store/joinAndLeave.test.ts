import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ME, server, type Asked } from '@/test/fakeServer'
import { JoinableNote } from '@/components/JoinIncident'
import { flushAll } from '@/lib/syncAll'
import { inWords, unsent } from '@/lib/unsent'
import type { Incident } from '@/lib/types'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useWaypoints } from './useWaypoints'

/** Finding a search to join, and leaving one, on a signal that comes and goes. */
const at = '2026-12-01T10:00:00.000Z'
const incident = (over: Partial<Incident> = {}) =>
  ({ id: 'inc', client_id: 'inc', team_id: null, incident_number: 'INC-1', status: 'active', created_by: 'other', created_at: at, updated_at: at, ...over }) as Incident
const down = () => new TypeError('Failed to fetch')

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
  useAuth.setState({ user: { id: ME } as never })
  useIncidents.setState({ cache: [incident()], pending: [], failed: [], syncing: false, ownerId: ME, currentIncidentId: 'inc' })
})

describe('the list of searches to join', () => {
  const says = async () =>
    renderToString(createElement(JoinableNote, { answer: await useIncidents.getState().listJoinable(), onAgain: () => {} }))

  it('says that none are running only when the server said so', async () => {
    server.answer = (a) => (a.table === 'rpc/navmate_active_incidents' ? { status: 200, body: [] } : undefined)
    expect(await says()).toMatch(/No searches are running/)
  })

  it('without a signal it says that the list needs one', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const html = await says()
    expect(html).not.toMatch(/No searches are running/)
    expect(html).toMatch(/needs a signal/)
    expect(html).toMatch(/Try again/)
  })

  it.each([
    ['no answer', down()],
    ['a server that is down', { status: 503, body: 'down' }],
    ['a refusal', { status: 400, body: { code: 'P0001', message: 'no', details: null, hint: null } }],
  ])('%s is not "none are running"', async (_, reply) => {
    server.answer = () => reply
    const html = await says()
    expect(html).not.toMatch(/No searches are running/)
    expect(html).toMatch(/Could not reach the server/)
    expect(html).toMatch(/Try again/)
  })
})

describe('an incident whose first save went through without an answer', () => {
  it('shows what command has made of it since, not what this phone sent first', async () => {
    server.answer = (a) => {
      if (a.table !== 'incidents') return undefined
      // The row is there already: the repeated save is skipped.
      if (a.method === 'POST') return { status: 201, body: [] }
      return { status: 200, body: [incident({ id: 'new', status: 'suspended', lkp_lat: 29.9, lkp_lng: -94.1, updated_at: '2026-12-01T11:00:00.000Z' })] }
    }
    useIncidents.setState({ cache: [], currentIncidentId: 'new', pending: [{ kind: 'create', incident: incident({ id: 'new', created_by: ME, lkp_lat: 29.5 }) }] })
    await useIncidents.getState().flush()
    await vi.waitFor(() => expect(useIncidents.getState().visible()[0]).toMatchObject({ status: 'suspended', lkp_lat: 29.9 }))
  })

  it('a change made here meanwhile still goes out, and stays on screen', async () => {
    let first = true
    server.answer = (a) => {
      if (a.table !== 'incidents') return undefined
      if (a.method === 'PATCH') return first ? ((first = false), down()) : undefined
      return a.method === 'POST' ? { status: 201, body: [] } : { status: 200, body: [incident({ id: 'new', status: 'suspended', incident_name: 'Command' })] }
    }
    useIncidents.setState({
      cache: [], currentIncidentId: 'new',
      pending: [{ kind: 'create', incident: incident({ id: 'new', created_by: ME }) }, { kind: 'update', id: 'new', patch: { incident_name: 'Crew' } }],
    })
    await useIncidents.getState().flush()
    await vi.waitFor(() => expect(useIncidents.getState().visible()[0]).toMatchObject({ status: 'suspended', incident_name: 'Crew' }))
  })
})

describe('leaving a search', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222'
  const phone = (on: boolean) => vi.stubGlobal('navigator', { onLine: on })
  const left = () => server.asked.filter((a) => a.table === 'rpc/navmate_leave_incident').map((a) => (a.body as { p_incident_id: string }).p_incident_id)
  const waiting = () => inWords(unsent().waiting)
  beforeEach(() => {
    useIncidents.setState({ leaving: [] })
    useWaypoints.setState({ cache: [], pending: [], failed: [], syncing: false, ownerId: ME })
  })

  it('out of signal: command is told as soon as there is one, once', async () => {
    phone(false)
    expect(await useIncidents.getState().leaveIncident('inc')).toBe(false)
    expect(useIncidents.getState().currentIncidentId).toBeNull()
    expect(waiting()).toBe('1 search left')
    phone(true)
    await flushAll()
    expect(left()).toEqual(['inc'])
    expect(waiting()).toBe('')
    await flushAll()
    expect(left()).toEqual(['inc'])
  })

  it.each([
    ['no answer', down()],
    ['a server that is down', { status: 503, body: 'down' }],
  ])('%s: kept until the server has it, also after a restart', async (_, reply) => {
    server.answer = (a) => (a.table === 'rpc/navmate_leave_incident' ? reply : undefined)
    expect(await useIncidents.getState().leaveIncident('inc')).toBe(false)
    expect(waiting()).toBe('1 search left')
    const kept = useIncidents.persist.getOptions().partialize!(useIncidents.getState()) as { leaving: unknown[] }
    expect(kept.leaving).toHaveLength(1)
    server.answer = () => undefined
    await flushAll()
    expect(waiting()).toBe('')
  })

  it('what the crew recorded there goes first: afterwards it would be refused', async () => {
    phone(false)
    await useWaypoints.getState().create({ name: 'A', lat: 29, lon: -94, incident_id: 'inc' } as never)
    await useIncidents.getState().leaveIncident('inc')
    phone(true)
    const order: string[] = []
    let refused = true
    server.answer = (a: Asked) => {
      if (a.method === 'POST') order.push(a.table)
      return a.table === 'waypoints' && refused ? ((refused = false), down()) : undefined
    }
    await flushAll()
    expect(order).toEqual(['waypoints'])
    await flushAll()
    expect(order).toEqual(['waypoints', 'waypoints', 'rpc/navmate_leave_incident'])
  })

  it('but work that can never go does not keep the crew on it for ever', async () => {
    useIncidents.setState({ leaving: [{ id: 'inc', userId: ME, waited: 0 }] })
    useWaypoints.setState({ pending: [{ kind: 'update', id: 'w', patch: { name: 'x' } }] })
    server.answer = (a) => (a.table === 'waypoints' ? down() : undefined)
    for (let i = 0; i < 20; i++) await flushAll()
    expect(left()).toEqual(['inc'])
  })

  it('joining it again before that: the crew is on it, and stays on it', async () => {
    phone(false)
    await useIncidents.getState().leaveIncident('inc')
    phone(true)
    server.answer = (a) => (a.table === 'rpc/navmate_join_incident' ? { status: 200, body: '"joined"' } : a.table === 'incidents' ? { status: 200, body: [incident()] } : undefined)
    expect(await useIncidents.getState().joinIncident('inc')).toBe('joined')
    await flushAll()
    expect(left()).toEqual([])
    expect(waiting()).toBe('')
  })

  it('is only ever sent under the sign-in that left, and survives the phone changing hands', async () => {
    useIncidents.setState({ leaving: [{ id: 'inc', userId: OTHER, waited: 0 }] })
    useIncidents.getState().clearLocal()
    await flushAll()
    expect(left()).toEqual([])
    expect(waiting()).toBe('')
    expect(useIncidents.getState().leaving).toHaveLength(1)
  })
})
