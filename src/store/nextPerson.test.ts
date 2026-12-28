import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import { discardRefused, retryRefused, unsent } from '@/lib/unsent'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useIncidentShare } from './useIncidentShare'
import { useSearchAreas } from './useSearchAreas'
import { useSos } from './useSos'
import { useTracker } from './useTracker'

/**
 * One phone, two people. What the first one left waiting stays theirs, and
 * nothing the second one sends may carry the first one's unit.
 */
const BEFORE = 'the-person-before'
const mark = (ownerId: string, areaId: string) => ({
  areaId, incidentId: 'inc', name: 'R2', patch: { status: 'completed' }, ownerId, attempts: 0,
}) as never
const incident = { id: 'inc', client_id: 'inc', incident_number: 'T-1', team_id: null, incident_type: 'person_overboard', status: 'active', created_by: ME, created_at: '2026-08-01T09:00:00Z', updated_at: '2026-08-01T09:00:00Z' } as never

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: false })
  server.reset()
  useAuth.setState({ user: { id: ME } as never })
  useIncidents.setState({ cache: [incident], pending: [], failed: [], ownerId: ME, currentIncidentId: 'inc' })
  useSearchAreas.setState({ byIncident: {}, pendingMarks: [], failedMarks: [], startedAt: {}, ownerId: null })
  useIncidentShare.setState({ queue: [], refused: {}, unitIds: { inc: 'boat-3' }, unitOwner: BEFORE })
  useSos.setState({ entries: [], outbox: [] })
})

describe('segment marks the person before left waiting', () => {
  it('are not counted as this person\'s', () => {
    useSearchAreas.setState({ pendingMarks: [mark(BEFORE, 'a'), mark(ME, 'b')] })
    expect(unsent().waiting).toEqual({ 'segment marks': 1 })
  })

  it('are not shown, tried again or deleted by this person when the server refused them', async () => {
    useSearchAreas.setState({ failedMarks: [{ mark: mark(BEFORE, 'a'), reason: 'no' }, { mark: mark(ME, 'b'), reason: 'no' }] })
    expect(unsent().refused.find((g) => g.kind === 'segment marks')?.items).toHaveLength(1)
    await retryRefused('segment marks')
    expect(useSearchAreas.getState().pendingMarks.map((m) => m.areaId)).toEqual(['b'])
    discardRefused('segment marks')
    expect(useSearchAreas.getState().failedMarks.map((f) => f.mark.areaId)).toEqual(['a'])
  })
})

describe('the unit of the person before', () => {
  it('does not go out with this person\'s SOS', async () => {
    useTracker.setState({ fix: null })
    vi.stubGlobal('navigator', { onLine: false, geolocation: undefined })
    await useSos.getState().raise()
    expect(useSos.getState().entries[0]).toMatchObject({ userId: ME, incidentId: 'inc', unitId: null })
    useIncidentShare.setState({ unitOwner: ME, unitIds: { inc: 'boat-7' } })
    await useSos.getState().raise()
    expect(useSos.getState().entries.map((e) => e.unitId)).toContain('boat-7')
  })
})
