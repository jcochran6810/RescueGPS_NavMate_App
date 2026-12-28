import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ME, server } from '@/test/fakeServer'
import { JoinableNote } from '@/components/JoinIncident'
import type { Incident } from '@/lib/types'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'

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
