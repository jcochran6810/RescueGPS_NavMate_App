import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked, type Reply } from '@/test/fakeServer'
import type { SearchArea } from '@/lib/command'
import { unsent } from '@/lib/unsent'
import { useAuth } from './useAuth'
import { useSearchAreas, withPendingMarks } from './useSearchAreas'

/**
 * A crew marks a river segment. What it said is on screen at once, and stays
 * there for as long as it is on its way. A mark the server does not take is
 * told, and the segment then shows what command has, not what the crew said.
 */
const segment = (over: Partial<SearchArea> = {}): SearchArea => ({
  id: 'seg-1', incident_id: 'inc', name: 'R2', area_type: null, polygon: null, coordinates: null, status: 'pending', priority: null,
  segment_number: 2, along_start_m: 800, along_end_m: 1600, source: 'narrow_water', deleted_at: null, ...over,
})
let atCommand: SearchArea[]
const command = (a: Asked): Reply | undefined =>
  a.table === 'search_areas' && a.method === 'GET' ? { status: 200, body: atCommand } : undefined
const areas = () => useSearchAreas.getState()
const shown = () => withPendingMarks(areas().byIncident.inc ?? [], areas().pendingMarks, ME).find((a) => a.id === 'seg-1')?.status
const refusal = () => unsent().refused.find((g) => g.kind === 'segment marks')?.items[0]

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('navigator', { onLine: true })
  vi.useFakeTimers({ now: new Date(2026, 8, 24, 14, 5), toFake: ['Date'] })
  server.reset()
  atCommand = [segment()]
  server.answer = command
  useAuth.setState({ user: { id: ME } as never })
  useSearchAreas.setState({ byIncident: { inc: [segment()] }, pendingMarks: [], failedMarks: [], startedAt: {}, ownerId: ME })
})

describe('a mark on its way', () => {
  it('stays on screen when the list is read again before it has gone', async () => {
    server.answer = (a) => command(a) ?? (a.method === 'PATCH' ? { status: 503, body: 'down' } : undefined)
    await areas().markSegment(segment(), 'completed')
    expect(shown()).toBe('completed')
    await areas().load('inc')
    expect(areas().pendingMarks).toHaveLength(1)
    expect(shown()).toBe('completed')
  })

  it('and once the server has it', async () => {
    await areas().markSegment(segment(), 'completed')
    expect(areas().pendingMarks).toEqual([])
    expect(shown()).toBe('completed')
  })
})

describe('a mark the server did not take', () => {
  it('leaves the segment as command has it, and says which mark it was', async () => {
    server.answer = (a) => command(a) ?? (a.method === 'PATCH' ? { status: 200, body: [] } : undefined)
    await areas().markSegment(segment(), 'completed')
    expect(shown()).toBe('pending')
    expect(refusal()).toEqual({ what: 'Segment "R2": Searched, 14:05', reason: expect.stringMatching(/not on this search/i) })
  })

  it('because command cut the river again meanwhile: says so, with the old name', async () => {
    server.answer = (a) => command(a) ?? (a.method === 'PATCH' ? { status: 200, body: [] } : undefined)
    atCommand = [segment({ id: 'seg-9', name: 'R1' })]
    await areas().markSegment(segment(), 'completed')
    await vi.waitFor(() => expect(refusal()?.reason).toMatch(/command has cut this water into new segments/i))
    expect(refusal()?.what).toBe('Segment "R2": Searched, 14:05')
    expect(areas().byIncident.inc.map((a) => a.id)).toEqual(['seg-9'])
  })
})
