import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import type { Incident, Team } from '@/lib/types'
import { useAuth } from './useAuth'
import { changeTeam, searchLostWith, startWith } from './changeTeam'
import { useIncidents } from './useIncidents'
import { useTeams } from './useTeams'
import { useToast } from './useToast'

/**
 * The list of teams at the top of every page also decides which search a
 * teammate's phone is on. One touch on it took the boat off command's map and
 * emptied the search screens, and nothing said so.
 */
const team = (id: string, name: string) => ({ id, name, join_code: '', created_at: '', created_by: '' }) as unknown as Team
const BAY = team('bay', 'Bay crew')
const CITY = team('city', 'City crew')
const search = (id: string, team_id: string | null, over: Partial<Incident> = {}) =>
  ({
    id, client_id: id, team_id, incident_number: `INC-${id}`, incident_type: 'kayak', incident_name: '', status: 'active',
    created_by: 'a teammate', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', ...over,
  }) as Incident

const asked: string[] = []
const answer = (yes: boolean) => vi.stubGlobal('confirm', (q: string) => (asked.push(q), yes))
const active = () => useIncidents.getState().activeIncident(useTeams.getState().activeTeamId)?.id ?? null

beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  server.reset()
  asked.length = 0
  useAuth.setState({ user: { id: ME } as never })
  useTeams.setState({ teams: [BAY, CITY], activeTeamId: 'bay' })
  useIncidents.setState({ cache: [search('1', 'bay')], pending: [], failed: [], currentIncidentId: null, lastSearchId: null, ownerId: ME })
  useToast.setState({ message: '' })
})

describe('changing the team at the top while on its search', () => {
  it('asks first and says what stops; "no" changes nothing', () => {
    answer(false)
    expect(changeTeam(null)).toBe(false)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('off INC-1')
    expect(asked[0]).toContain('command no longer sees where you are')
    expect(useTeams.getState().activeTeamId).toBe('bay')
    expect(active()).toBe('1')
  })

  it('"yes" goes, and says how to get back', () => {
    answer(true)
    expect(changeTeam(null)).toBe(true)
    expect(active()).toBeNull()
    expect(useToast.getState().message).toBe('You are off INC-1. To go back, choose Bay crew at the top.')
  })

  it('to a team with a search of its own: names it', () => {
    useIncidents.setState({ cache: [search('1', 'bay'), search('2', 'city')] })
    answer(true)
    changeTeam('city')
    expect(asked[0]).toContain('you go to INC-2 instead')
    expect(active()).toBe('2')
    expect(useToast.getState().message).toContain('You are off INC-1 and on INC-2')
  })

  it('on a search they joined themselves they stay on it, and are told what changes', () => {
    useIncidents.setState({ cache: [search('9', null)], currentIncidentId: '9' })
    answer(false)
    expect(searchLostWith('city')).toBeNull()
    expect(changeTeam('city')).toBe(false)
    expect(asked[0]).toContain('You stay on it')
    expect(asked[0]).toContain('saved under City crew')
  })

  it('asks nothing off a search', () => {
    useIncidents.setState({ cache: [] })
    answer(false)
    expect(changeTeam('city')).toBe(true)
    expect(asked).toEqual([])
    expect(useTeams.getState().activeTeamId).toBe('city')
  })
})

describe('joining or creating a team while on a search', () => {
  it('does not take the crew off it by itself', async () => {
    server.answer = (a) =>
      a.table === 'rpc/join_team' ? { status: 200, body: CITY } : a.table === 'teams' ? { status: 200, body: [BAY, CITY] } : undefined
    const { team: joined } = await useTeams.getState().joinTeam('ABC123')
    expect(joined?.id).toBe('city')
    expect(active()).toBe('1')

    answer(false)
    startWith(joined!, 'Joined City crew')
    expect(asked).toHaveLength(1)
    expect(active()).toBe('1')
    expect(useToast.getState().message).toBe('Joined City crew. Choose City crew at the top when you want to work with it.')
  })

  it('off a search the new team is chosen at once', () => {
    useIncidents.setState({ cache: [] })
    answer(false)
    startWith(CITY, 'Joined City crew')
    expect(useTeams.getState().activeTeamId).toBe('city')
    expect(useToast.getState().message).toBe('Joined City crew')
  })
})
